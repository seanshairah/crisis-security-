package zw.co.crisis.security.patrol

import org.json.JSONObject

/** Matches the portal: fuel is a gauge reading, so a short ordered scale. */
object VehicleOptions {
    val FUEL = listOf("FULL" to "Full", "THREE_QUARTER" to "3/4", "HALF" to "Half", "QUARTER" to "1/4", "RESERVE" to "Reserve")
    val FUEL_LEVEL = mapOf("FULL" to 4, "THREE_QUARTER" to 3, "HALF" to 2, "QUARTER" to 1, "RESERVE" to 0)
    val TYPES = listOf("TRUCK" to "Truck", "TANKER" to "Tanker", "VAN" to "Van", "CAR" to "Car", "TRACTOR" to "Tractor", "OTHER" to "Other")
    fun fuelLabel(key: String?) = FUEL.firstOrNull { it.first == key }?.second ?: "—"
}

private fun parseKm(text: String): Int? = text.trim().takeIf { it.matches(Regex("\\d{1,7}")) }?.toIntOrNull()

/** An incoming truck. Quick to fill: three typed fields are required, the rest are optional or one-tap. */
class VehicleArriveForm {
    var checkpointId = ""
    var truckRegistration = ""
    var trailerRegistration = ""
    var vehicleType = "TRUCK"
    var driverName = ""
    var driverIdNumber = ""
    var transportCompany = ""
    var purpose = ""
    var destination = ""
    var fuel = ""
    var odometer = ""
    var note = ""
    var occurredAt = System.currentTimeMillis()

    fun problems(): Map<String, String> = buildMap {
        if (checkpointId.isBlank()) put("checkpoint", "Choose the gate")
        if (truckRegistration.trim().length < 2) put("truck", "Enter the truck registration")
        if (driverName.trim().length < 2) put("driver", "Enter the driver's name")
        if (purpose.trim().length < 2) put("purpose", "Enter the purpose of the visit")
        if (fuel.isBlank()) put("fuel", "Select the fuel level")
        if (parseKm(odometer) == null) put("odometer", "Enter the odometer reading in whole km")
    }

    fun toCommand(commandId: String, sessionId: String, capturedAt: String): JSONObject = JSONObject()
        .put("module", "VEHICLE").put("action", "VEHICLE_ARRIVE").put("commandId", commandId).put("sessionId", sessionId)
        .put("checkpointId", checkpointId).put("capturedAt", capturedAt)
        .put("truckRegistration", truckRegistration.trim()).put("trailerRegistration", trailerRegistration.trim())
        .put("vehicleType", vehicleType).put("driverName", driverName.trim()).put("driverIdNumber", driverIdNumber.trim())
        .put("transportCompany", transportCompany.trim()).put("purpose", purpose.trim()).put("destination", destination.trim())
        .put("fuel", fuel).put("odometerKm", parseKm(odometer) ?: 0).put("note", note.trim())

    fun toDraft(): JSONObject = JSONObject().put("checkpointId", checkpointId).put("truckRegistration", truckRegistration).put("trailerRegistration", trailerRegistration)
        .put("vehicleType", vehicleType).put("driverName", driverName).put("driverIdNumber", driverIdNumber).put("transportCompany", transportCompany)
        .put("purpose", purpose).put("destination", destination).put("fuel", fuel).put("odometer", odometer).put("note", note)

    companion object {
        fun fromDraft(d: JSONObject?): VehicleArriveForm = VehicleArriveForm().also { f ->
            if (d == null) return@also
            f.checkpointId = d.optString("checkpointId"); f.truckRegistration = d.optString("truckRegistration"); f.trailerRegistration = d.optString("trailerRegistration")
            f.vehicleType = d.optString("vehicleType", "TRUCK").ifBlank { "TRUCK" }; f.driverName = d.optString("driverName"); f.driverIdNumber = d.optString("driverIdNumber")
            f.transportCompany = d.optString("transportCompany"); f.purpose = d.optString("purpose"); f.destination = d.optString("destination")
            f.fuel = d.optString("fuel"); f.odometer = d.optString("odometer"); f.note = d.optString("note")
        }

        /** A returning truck: the stable facts come from its last visit, the readings and the purpose are always fresh. */
        fun returning(last: JSONObject): VehicleArriveForm = VehicleArriveForm().also { f ->
            f.truckRegistration = last.optString("truckRegistration"); f.trailerRegistration = last.optString("trailerRegistration")
            f.vehicleType = last.optString("vehicleType", "TRUCK").ifBlank { "TRUCK" }; f.driverName = last.optString("driverName")
            f.transportCompany = last.optString("transportCompany"); f.destination = last.optString("destination")
        }
    }
}

/** A truck leaving. The arrival readings are shown to the guard so a mistyped odometer is caught on the spot. */
class VehicleDepartForm(val visitId: String, val arrivalOdometerKm: Int?, val arrivalFuel: String?) {
    var checkpointId = ""
    var fuel = ""
    var odometer = ""
    var driverConfirmed = false
    var cargoReference = ""
    var destination = ""
    var note = ""

    fun problems(): Map<String, String> = buildMap {
        if (checkpointId.isBlank()) put("checkpoint", "Choose the gate")
        if (fuel.isBlank()) put("fuel", "Select the fuel level")
        if (parseKm(odometer) == null) put("odometer", "Enter the odometer reading in whole km")
        if (!driverConfirmed) put("driver", "Ask the driver to confirm the details")
    }

    /** Cautions that do not block saving: the server records them as exceptions for a supervisor. */
    fun cautions(): List<String> = buildList {
        val km = parseKm(odometer)
        if (km != null && arrivalOdometerKm != null && km < arrivalOdometerKm) add("Odometer is lower than on arrival ($arrivalOdometerKm km). Check the reading.")
        val a = VehicleOptions.FUEL_LEVEL[arrivalFuel]
        val d = VehicleOptions.FUEL_LEVEL[fuel]
        if (a != null && d != null && d > a) add("Fuel is higher than on arrival. Check the gauge.")
    }

    fun toCommand(commandId: String, sessionId: String, capturedAt: String): JSONObject = JSONObject()
        .put("module", "VEHICLE").put("action", "VEHICLE_DEPART").put("commandId", commandId).put("sessionId", sessionId)
        .put("checkpointId", checkpointId).put("capturedAt", capturedAt).put("visitId", visitId)
        .put("fuel", fuel).put("odometerKm", parseKm(odometer) ?: 0).put("driverConfirmed", driverConfirmed)
        .put("cargoReference", cargoReference.trim()).put("destination", destination.trim()).put("note", note.trim())
}
