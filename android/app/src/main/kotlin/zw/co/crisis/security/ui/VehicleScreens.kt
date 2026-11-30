package zw.co.crisis.security.ui

import android.content.Context
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import zw.co.crisis.security.R
import zw.co.crisis.security.patrol.GateTracks
import zw.co.crisis.security.patrol.VehicleArriveForm
import zw.co.crisis.security.patrol.VehicleDepartForm
import zw.co.crisis.security.patrol.VehicleOptions
import zw.co.crisis.security.ui.Ui.MATCH
import zw.co.crisis.security.ui.Ui.WRAP

/**
 * Vehicle movement: the trucks inside, an incoming-truck form, and a departure form. Drawn from plain models so snapshot
 * tests render exactly what ships. One screen per task: a guard at night should not have to hunt through steps.
 */
object VehicleScreens {
    data class Truck(val title: String, val subtitle: String, val inside: Boolean, val tracks: List<GateTracks.Track> = emptyList())
    data class Home(val site: String, val signedIn: Boolean, val message: String?, val inside: List<Truck>, val matches: List<Truck>, val searched: Boolean, val saved: List<Truck>)

    interface HomeActions { fun back() {}; fun arrive() {}; fun find(query: String) {}; fun refresh() {}; fun pickInside(index: Int) {}; fun pickMatch(index: Int) {} }
    interface ArriveActions { fun back() {}; fun gate() {}; fun type(t: String) {}; fun fuel(f: String) {}; fun save() {} }
    interface DepartActions { fun back() {}; fun gate() {}; fun fuel(f: String) {}; fun confirm(on: Boolean) {}; fun save() {} }

    private fun dp(c: Context, v: Number) = GateScreens.dp(c, v)

    private fun truckCard(c: Context, t: Truck, onClick: (() -> Unit)?) = GateScreens.card(c).apply {
        addView(Ui.row(c, 8).apply {
            addView(Ui.text(c, t.title, 16f, R.color.ink, 700), LinearLayout.LayoutParams(0, WRAP, 1f))
            addView(Ui.text(c, if (t.inside) "Inside" else "Left", 11f, if (t.inside) R.color.warn else R.color.ink2, 700).apply {
                background = Ui.round(c, c.getColor(if (t.inside) R.color.warn_soft else R.color.chip), 10); setPadding(dp(c, 8), dp(c, 4), dp(c, 8), dp(c, 4))
            })
        })
        if (t.subtitle.isNotBlank()) addView(Ui.text(c, t.subtitle, 13f, R.color.ink2), Ui.lp(MATCH, WRAP, dp(c, 3)))
        if (t.tracks.isNotEmpty()) addView(Ui.row(c, 6).apply { t.tracks.forEach { addView(GateScreens.miniChip(c, it)) } }, Ui.lp(MATCH, WRAP, dp(c, 8)))
        if (onClick != null) { isClickable = true; isFocusable = true; contentDescription = "${t.title}, ${if (t.inside) "inside, record departure" else "returning, record arrival"}"; setOnClickListener { onClick() } }
    }

    // ── Home ──────────────────────────────────────────────────────────────────────────────────
    fun home(c: Context, m: Home, a: HomeActions): View {
        val col = GateScreens.page(c)
        GateScreens.header(c, col, "Patrol", { a.back() }, "Vehicle movement", if (m.signedIn) "${m.site} · On duty" else "Sign in for your shift first", null)
        if (!m.signedIn) {
            col.addView(Ui.text(c, "Open Home and sign in to record a vehicle.", 15f, R.color.ink2), Ui.lp(MATCH, WRAP, dp(c, 20)))
            return col
        }
        if (m.message != null) col.addView(Ui.text(c, m.message, 13f, R.color.warn_text).apply { background = Ui.round(c, c.getColor(R.color.warn_soft), 14, c.getColor(R.color.warn_line)); setPadding(dp(c, 14), dp(c, 10), dp(c, 14), dp(c, 10)) }, Ui.lp(MATCH, WRAP, dp(c, 12)))
        col.addView(GateScreens.cta(c, "Record incoming vehicle", R.drawable.ms_arrow_forward) { a.arrive() }, Ui.lp(MATCH, dp(c, 56), dp(c, 16)))
        lateinit var query: EditText
        col.addView(Ui.row(c, 8).apply {
            background = Ui.round(c, c.getColor(R.color.surface), 14, c.getColor(R.color.line)); setPadding(dp(c, 14), 0, dp(c, 6), 0)
            addView(Ui.icon(c, R.drawable.ms_search, 20, R.color.ink2))
            query = EditText(c).apply {
                hint = "Find a truck by registration"; textSize = 14f; setTextColor(c.getColor(R.color.ink)); setHintTextColor(c.getColor(R.color.ink3)); background = null; maxLines = 1
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS; imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH
                setOnEditorActionListener { v, _, _ -> a.find(v.text.toString().trim()); true }
            }
            addView(query, LinearLayout.LayoutParams(0, MATCH, 1f))
            addView(Ui.text(c, "Find", 14f, R.color.accent, 700).apply { setPadding(dp(c, 12), dp(c, 12), dp(c, 12), dp(c, 12)); isClickable = true; setOnClickListener { a.find(query.text.toString().trim()) } })
        }, Ui.lp(MATCH, dp(c, 48), dp(c, 14)))
        if (m.searched) {
            col.addView(Ui.text(c, if (m.matches.isEmpty()) "No truck found with that registration" else "Matching trucks", 13f, R.color.ink2, 600), Ui.lp(MATCH, WRAP, dp(c, 18)))
            m.matches.forEachIndexed { i, t -> col.addView(truckCard(c, t) { a.pickMatch(i) }, Ui.lp(MATCH, WRAP, dp(c, 8))) }
        }
        if (m.saved.isNotEmpty()) {
            col.addView(Ui.text(c, "Saved on this phone", 13f, R.color.ink2, 600), Ui.lp(MATCH, WRAP, dp(c, 18)))
            m.saved.forEach { col.addView(truckCard(c, it, null), Ui.lp(MATCH, WRAP, dp(c, 8))) }
        }
        col.addView(Ui.text(c, if (m.inside.isEmpty()) "No trucks inside" else "Inside now · tap to record departure", 13f, R.color.ink2, 600), Ui.lp(MATCH, WRAP, dp(c, 18)))
        m.inside.forEachIndexed { i, t -> col.addView(truckCard(c, t) { a.pickInside(i) }, Ui.lp(MATCH, WRAP, dp(c, 8))) }
        return col
    }

    // ── Incoming vehicle ──────────────────────────────────────────────────────────────────────
    private fun fuelChips(c: Context, col: LinearLayout, selected: String, error: String?, onPick: (String) -> Unit) {
        col.addView(GateScreens.label(c, "Fuel level"), Ui.lp(MATCH, WRAP, dp(c, 12)))
        GateScreens.chips(c, col, VehicleOptions.FUEL, selected, onPick)
        GateScreens.errorLine(c, col, error)
    }

    fun arrive(c: Context, f: VehicleArriveForm, site: String, gateName: String, errors: Map<String, String>, a: ArriveActions): View {
        val col = GateScreens.page(c)
        GateScreens.header(c, col, "Vehicle movement", { a.back() }, "Incoming vehicle", "$site · On duty", null)
        col.addView(GateScreens.label(c, "Gate"), Ui.lp(MATCH, WRAP, dp(c, 12)))
        col.addView(GateScreens.select(c, gateName.ifBlank { "Choose the gate" }, errors.containsKey("checkpoint")) { a.gate() }, Ui.lp(MATCH, dp(c, 48), dp(c, 5)))
        GateScreens.errorLine(c, col, errors["checkpoint"])
        GateScreens.field(c, col, "Truck registration", f.truckRegistration, "e.g. AFN 4821", errors["truck"], null, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS) { f.truckRegistration = it }
        GateScreens.field(c, col, "Trailer registration", f.trailerRegistration, "If there is a trailer", null, "optional", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS) { f.trailerRegistration = it }
        col.addView(GateScreens.label(c, "Vehicle type"), Ui.lp(MATCH, WRAP, dp(c, 12)))
        VehicleOptions.TYPES.chunked(3).forEach { row -> GateScreens.chips(c, col, row, f.vehicleType) { a.type(it) } }
        GateScreens.field(c, col, "Driver's full name", f.driverName, "Driver", errors["driver"]) { f.driverName = it }
        GateScreens.field(c, col, "Driver's ID or licence number", f.driverIdNumber, "ID or licence", null, "optional") { f.driverIdNumber = it }
        GateScreens.field(c, col, "Transport company", f.transportCompany, "Company", null, "optional") { f.transportCompany = it }
        GateScreens.field(c, col, "Purpose of visit", f.purpose, "e.g. Deliver maize", errors["purpose"]) { f.purpose = it }
        GateScreens.field(c, col, "Warehouse or destination", f.destination, "Warehouse", null, "optional") { f.destination = it }
        fuelChips(c, col, f.fuel, errors["fuel"]) { a.fuel(it) }
        GateScreens.field(c, col, "Odometer (km)", f.odometer, "e.g. 120345", errors["odometer"], null, InputType.TYPE_CLASS_NUMBER) { f.odometer = it }
        GateScreens.field(c, col, "Observations", f.note, "Anything unusual", null, "optional") { f.note = it }
        col.addView(GateScreens.cta(c, "Save arrival", R.drawable.ms_task_alt) { a.save() }, Ui.lp(MATCH, dp(c, 52), dp(c, 20)))
        return col
    }

    // ── Departure ─────────────────────────────────────────────────────────────────────────────
    fun depart(c: Context, f: VehicleDepartForm, truck: String, summary: String, gateName: String, errors: Map<String, String>, a: DepartActions): View {
        val col = GateScreens.page(c)
        GateScreens.header(c, col, "Vehicle movement", { a.back() }, "Vehicle departure", truck, null)
        col.addView(GateScreens.card(c).apply { addView(Ui.text(c, "On arrival", 12f, R.color.ink2, 600)); addView(Ui.text(c, summary, 14f), Ui.lp(MATCH, WRAP, dp(c, 4))) }, Ui.lp(MATCH, WRAP, dp(c, 14)))
        col.addView(GateScreens.label(c, "Gate"), Ui.lp(MATCH, WRAP, dp(c, 12)))
        col.addView(GateScreens.select(c, gateName.ifBlank { "Choose the gate" }, errors.containsKey("checkpoint")) { a.gate() }, Ui.lp(MATCH, dp(c, 48), dp(c, 5)))
        GateScreens.errorLine(c, col, errors["checkpoint"])
        fuelChips(c, col, f.fuel, errors["fuel"]) { a.fuel(it) }
        GateScreens.field(c, col, "Odometer (km)", f.odometer, "e.g. 120357", errors["odometer"], null, InputType.TYPE_CLASS_NUMBER) { f.odometer = it }
        GateScreens.field(c, col, "Cargo or stock reference", f.cargoReference, "e.g. DN-20418", null, "optional") { f.cargoReference = it }
        GateScreens.field(c, col, "Destination", f.destination, "Where it is going", null, "optional") { f.destination = it }
        GateScreens.field(c, col, "Observations", f.note, "Anything unusual", null, "optional") { f.note = it }
        col.addView(Ui.row(c, 12).apply {
            background = Ui.round(c, c.getColor(if (f.driverConfirmed) R.color.accent_soft else R.color.surface), 14, c.getColor(if (errors.containsKey("driver")) R.color.critical else if (f.driverConfirmed) R.color.accent else R.color.line))
            setPadding(dp(c, 14), dp(c, 12), dp(c, 14), dp(c, 12)); gravity = Gravity.CENTER_VERTICAL
            addView(Ui.icon(c, if (f.driverConfirmed) R.drawable.ms_check_circle else R.drawable.ms_task_alt, 24, if (f.driverConfirmed) R.color.accent else R.color.ink2))
            addView(Ui.text(c, "The driver confirms these details are correct", 14f), LinearLayout.LayoutParams(0, WRAP, 1f))
            isClickable = true; isFocusable = true; contentDescription = "Driver confirmation" + if (f.driverConfirmed) ", confirmed" else ", not confirmed"; setOnClickListener { a.confirm(!f.driverConfirmed) }
        }, Ui.lp(MATCH, WRAP, dp(c, 14)))
        GateScreens.errorLine(c, col, errors["driver"])
        f.cautions().forEach { col.addView(Ui.text(c, it, 13f, R.color.warn_text).apply { background = Ui.round(c, c.getColor(R.color.warn_soft), 14, c.getColor(R.color.warn_line)); setPadding(dp(c, 14), dp(c, 10), dp(c, 14), dp(c, 10)) }, Ui.lp(MATCH, WRAP, dp(c, 10))) }
        col.addView(GateScreens.cta(c, "Save departure", R.drawable.ms_task_alt) { a.save() }, Ui.lp(MATCH, dp(c, 52), dp(c, 20)))
        return col
    }
}
