package zw.co.crisis.security.ui

import android.os.Bundle
import android.view.View
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import zw.co.crisis.security.R
import zw.co.crisis.security.data.Prefs
import zw.co.crisis.security.net.ApiClient
import zw.co.crisis.security.patrol.GateForm
import zw.co.crisis.security.patrol.GateRuntime
import zw.co.crisis.security.patrol.GateTracks
import zw.co.crisis.security.patrol.PatrolStore
import zw.co.crisis.security.patrol.VehicleArriveForm
import zw.co.crisis.security.patrol.VehicleDepartForm
import zw.co.crisis.security.patrol.VehicleOptions
import java.text.DateFormat
import java.util.Date
import java.util.UUID

/**
 * Vehicle movement for the warehouse guard: record an incoming truck, record its departure, find a returning truck.
 * Records are kept in the phone's ledger first and sent when there is signal, exactly like gate checks.
 */
class VehicleActivity : AppCompatActivity() {
    private enum class Step { HOME, ARRIVE, DEPART, RESULT }

    private lateinit var store: PatrolStore
    private lateinit var prefs: Prefs
    private var data = JSONObject()
    private var step = Step.HOME
    private var busy = false
    private var message: String? = null
    private var searched = false
    private var arriveForm: VehicleArriveForm? = null
    private var departForm: VehicleDepartForm? = null
    private var departTruck = ""
    private var departSummary = ""
    private var errors: Map<String, String> = emptyMap()
    private var resultCommand = ""
    private var resultWhat = ""
    private var chosenGate = ""

    private fun api() = ApiClient(prefs.serverUrl, prefs.deviceToken)
    private fun session() = store.config()?.optJSONObject("session")?.takeIf { System.currentTimeMillis() < PatrolStore.time(it.getString("expiresAt")) }
    private fun sessionId() = session()?.optString("id") ?: ""
    private fun site() = session()?.optString("siteName").orEmpty().ifBlank { "Your site" }
    private fun checkpoints(): List<Pair<String, String>> = data.optJSONArray("checkpoints")?.let { a -> (0 until a.length()).map { a.getJSONObject(it).let { o -> o.getString("id") to o.getString("name") } } } ?: emptyList()
    private fun gateName(id: String) = checkpoints().firstOrNull { it.first == id }?.second.orEmpty()
    private fun list(key: String): List<JSONObject> = data.optJSONArray(key)?.let { a -> (0 until a.length()).map { a.getJSONObject(it) } } ?: emptyList()
    private fun time(iso: String) = runCatching { DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(PatrolStore.time(iso))) }.getOrDefault("")
    private fun draftKey() = "vehicle-draft:${sessionId()}"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = PatrolStore.get(this); prefs = Prefs(this)
        data = store.meta("vehicle-cache:${sessionId()}")?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                errors = emptyMap()
                when (step) {
                    Step.ARRIVE -> { saveDraft(); arriveForm = null; go(Step.HOME) }
                    Step.DEPART, Step.RESULT -> { departForm = null; arriveForm = null; go(Step.HOME) }
                    Step.HOME -> finish()
                }
            }
        })
        go(Step.HOME)
        if (session() != null) lookup("")
    }

    override fun onPause() { saveDraft(); super.onPause() }

    private fun saveDraft() { val f = arriveForm ?: return; if (step == Step.ARRIVE) store.setMeta(draftKey(), f.toDraft().toString()) }
    private fun go(next: Step) { step = next; render() }

    private fun truck(v: JSONObject): VehicleScreens.Truck {
        val inside = v.optString("status") == "INSIDE"
        val sub = if (inside) "${v.optString("driverName")} · since ${time(v.optString("arrivedAt"))}" else "${v.optString("driverName")} · left ${time(v.optString("departedAt"))} · tap to record its return"
        return VehicleScreens.Truck(v.optString("truckRegistration"), sub, inside)
    }

    private fun home(): VehicleScreens.Home {
        val sid = sessionId()
        val insideRaw = list("inside")
        val saved = if (sid.isBlank()) emptyList() else store.gateSaved(sid).filter { it.command.optString("module") == "VEHICLE" }.map { s ->
            val arrive = s.command.optString("action") == "VEHICLE_ARRIVE"
            val title = if (arrive) s.command.optString("truckRegistration") else insideRaw.firstOrNull { it.optString("id") == s.command.optString("visitId") }?.optString("truckRegistration").orEmpty().ifBlank { "Departure" }
            VehicleScreens.Truck(title, "${if (arrive) "Arrival" else "Departure"} · ${DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(s.createdAt))}", arrive, GateTracks.forVehicle(s.state, s.result))
        }
        return VehicleScreens.Home(site(), sid.isNotBlank(), message, insideRaw.map { truck(it) }, list("matches").map { truck(it) }, searched, saved)
    }

    private fun render() {
        val view: View = when (step) {
            Step.HOME -> VehicleScreens.home(this, home(), object : VehicleScreens.HomeActions {
                override fun back() { finish() }
                override fun arrive() { if (!busy) startArrive(null) }
                override fun find(query: String) { searched = query.isNotBlank(); lookup(query) }
                override fun refresh() { lookup("") }
                override fun pickInside(index: Int) { list("inside").getOrNull(index)?.let { startDepart(it) } }
                override fun pickMatch(index: Int) { list("matches").getOrNull(index)?.let { if (it.optString("status") == "INSIDE") startDepart(it) else startArrive(it) } }
            })
            Step.ARRIVE -> run { val g = arriveForm!!; VehicleScreens.arrive(this, g, site(), gateName(g.checkpointId), errors, object : VehicleScreens.ArriveActions {
                override fun back() { saveDraft(); arriveForm = null; errors = emptyMap(); go(Step.HOME) }
                override fun gate() { pickGate { g.checkpointId = it } }
                override fun type(t: String) { g.vehicleType = t; render() }
                override fun fuel(f: String) { g.fuel = f; errors = errors - "fuel"; render() }
                override fun save() { errors = g.problems(); if (errors.isEmpty()) saveArrival(g) else render() }
            }) }
            Step.DEPART -> run { val g = departForm!!; VehicleScreens.depart(this, g, departTruck, departSummary, gateName(g.checkpointId), errors, object : VehicleScreens.DepartActions {
                override fun back() { departForm = null; errors = emptyMap(); go(Step.HOME) }
                override fun gate() { pickGate { g.checkpointId = it } }
                override fun fuel(f: String) { g.fuel = f; errors = errors - "fuel"; render() }
                override fun confirm(on: Boolean) { g.driverConfirmed = on; errors = errors - "driver"; render() }
                override fun save() { errors = g.problems(); if (errors.isEmpty()) saveDeparture(g) else render() }
            }) }
            Step.RESULT -> resultView()
        }
        GuardChrome.install(this, view, GuardChrome.Tab.PATROL)
    }

    private fun lookup(q: String) {
        if (busy || session() == null) return
        busy = true
        message = "Connecting to operations… Saved records stay on this phone."
        if (step == Step.HOME) render()
        lifecycleScope.launch {
            try {
                val r = withContext(Dispatchers.IO) { GateRuntime(this@VehicleActivity).sync(api()); api().vehicleList(sessionId(), q) }
                data = r
                if (q.isBlank()) store.setMeta("vehicle-cache:${sessionId()}", r.toString())
                message = null
            } catch (e: Exception) {
                message = if (e is ApiClient.ApiException) e.message ?: "Unable to load vehicles" else "No signal. Saved records stay on this phone; showing the last downloaded list."
            } finally { busy = false; if (step == Step.HOME) render() }
        }
    }

    private fun defaultGate(): String = chosenGate.ifBlank { checkpoints().singleOrNull()?.first.orEmpty() }

    private fun startArrive(last: JSONObject?) {
        if (session() == null) { render(); return }
        if (checkpoints().isEmpty()) { message = "Connect once to download this site's gates."; render(); return }
        errors = emptyMap()
        val draft = if (last == null) store.meta(draftKey())?.let { runCatching { JSONObject(it) }.getOrNull() } else null
        arriveForm = (if (last != null) VehicleArriveForm.returning(last) else VehicleArriveForm.fromDraft(draft)).also { if (it.checkpointId.isBlank()) it.checkpointId = defaultGate() }
        go(Step.ARRIVE)
    }

    private fun startDepart(v: JSONObject) {
        if (session() == null) return
        if (checkpoints().isEmpty()) { message = "Connect once to download this site's gates."; render(); return }
        val a = v.optJSONArray("events")?.let { ev -> (0 until ev.length()).map { ev.getJSONObject(it) }.firstOrNull { it.optString("kind") == "ARRIVAL" } }
        errors = emptyMap()
        departTruck = "${v.optString("truckRegistration")} · ${v.optString("reference")}"
        departSummary = "Arrived ${time(v.optString("arrivedAt"))} · Fuel ${VehicleOptions.fuelLabel(a?.optString("fuel"))} · Odometer ${a?.opt("odometerKm") ?: "—"} km\nDriver ${v.optString("driverName")}"
        departForm = VehicleDepartForm(v.getString("id"), a?.optInt("odometerKm", -1)?.takeIf { it >= 0 }, a?.optString("fuel")).also { it.checkpointId = defaultGate(); it.destination = v.optString("destination") }
        go(Step.DEPART)
    }

    private fun pickGate(set: (String) -> Unit) {
        val cps = checkpoints()
        AlertDialog.Builder(this).setTitle("Gate").setItems(cps.map { it.second }.toTypedArray()) { _, i -> set(cps[i].first); chosenGate = cps[i].first; errors = errors - "checkpoint"; render() }.show()
    }

    private fun saveArrival(f: VehicleArriveForm) {
        val cmd = f.toCommand(UUID.randomUUID().toString(), sessionId(), GateForm.iso(System.currentTimeMillis()))
        resultWhat = "Arrival of ${f.truckRegistration.trim().uppercase()}"
        finishSave(cmd); store.setMeta(draftKey(), null)
    }

    private fun saveDeparture(f: VehicleDepartForm) {
        val cmd = f.toCommand(UUID.randomUUID().toString(), sessionId(), GateForm.iso(System.currentTimeMillis()))
        resultWhat = "Departure of ${departTruck.substringBefore(" ·")}"
        finishSave(cmd)
    }

    private fun finishSave(cmd: JSONObject) {
        if (sessionId().isBlank()) { message = "Your shift has ended. Sign in again before saving."; go(Step.HOME); return }
        store.gateEnqueue(cmd)
        resultCommand = cmd.getString("commandId")
        errors = emptyMap(); step = Step.RESULT; render()
        lifecycleScope.launch {
            runCatching { withContext(Dispatchers.IO) { GateRuntime(this@VehicleActivity).sync(api()) } }
            if (step == Step.RESULT) render()
        }
    }

    private fun resultView(): View {
        val (state, res) = store.gateState(resultCommand) ?: ("QUEUED" to null)
        val tracks = GateTracks.forVehicle(state, res)
        val (head, body) = when (state) {
            "SENT" -> "Recorded" to "$resultWhat is recorded. Operations and the inventory system receive it automatically."
            "ATTENTION" -> "Needs operations" to (res ?: "Operations needs to look at this record.")
            else -> "Saved on this phone" to "$resultWhat is kept safely. It sends when you are back online. Do not record it again."
        }
        val done = { arriveForm = null; departForm = null; go(Step.HOME); lookup("") }
        return GateScreens.result(this, head, body, tracks, GateTracks.vehicleAdvice(tracks), done, done, listOf(R.drawable.ms_mobile, R.drawable.ms_task_alt), "Back to vehicles")
    }
}
