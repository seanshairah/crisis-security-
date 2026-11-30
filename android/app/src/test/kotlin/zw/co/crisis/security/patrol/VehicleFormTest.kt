package zw.co.crisis.security.patrol

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import zw.co.crisis.security.patrol.GateTracks.Tone

class VehicleFormTest {
    private fun filled() = VehicleArriveForm().apply {
        checkpointId = "g1"; truckRegistration = "AFN 4821"; driverName = "Tendai Moyo"; purpose = "Deliver maize"; fuel = "HALF"; odometer = "120345"
    }

    @Test fun aCompleteArrivalHasNoProblems() { assertTrue(filled().problems().isEmpty()) }

    @Test fun anEmptyArrivalNamesEveryMissingThing() {
        assertEquals(setOf("checkpoint", "truck", "driver", "purpose", "fuel", "odometer"), VehicleArriveForm().problems().keys)
    }

    @Test fun odometerMustBeWholeKilometres() {
        for (bad in listOf("", "abc", "12.5", "-4", "12345678")) { val f = filled().apply { odometer = bad }; assertTrue(bad, "odometer" in f.problems()) }
        assertTrue(filled().apply { odometer = "0" }.problems().isEmpty())
    }

    @Test fun theCommandMatchesThePortalContract() {
        val c = filled().apply { transportCompany = "Tafara Haulage" }.toCommand("11111111-1111-1111-1111-111111111111", "s1", "2026-11-30T08:00:00.000Z")
        assertEquals("VEHICLE", c.getString("module"))
        assertEquals("VEHICLE_ARRIVE", c.getString("action"))
        assertEquals(120345, c.getInt("odometerKm"))
        assertEquals("HALF", c.getString("fuel"))
        assertEquals("AFN 4821", c.getString("truckRegistration"))
        assertEquals("", c.getString("trailerRegistration"))
    }

    @Test fun aReturningTruckKeepsItsFactsButNotItsReadings() {
        val f = VehicleArriveForm.returning(JSONObject("""{"truckRegistration":"AFN 4821","driverName":"Tendai Moyo","vehicleType":"TANKER","transportCompany":"Tafara"}"""))
        assertEquals("AFN 4821", f.truckRegistration)
        assertEquals("TANKER", f.vehicleType)
        assertEquals("", f.odometer)
        assertEquals("", f.fuel)
        assertEquals("", f.purpose)
    }

    @Test fun aDraftSurvivesARestart() {
        val f = filled().apply { note = "Seal intact" }
        val back = VehicleArriveForm.fromDraft(JSONObject(f.toDraft().toString()))
        assertEquals("AFN 4821", back.truckRegistration)
        assertEquals("120345", back.odometer)
        assertEquals("Seal intact", back.note)
    }

    @Test fun departureNeedsFuelReadingAndTheDriversConfirmation() {
        val d = VehicleDepartForm("v1", 1000, "HALF").apply { checkpointId = "g1" }
        assertEquals(setOf("fuel", "odometer", "driver"), d.problems().keys)
        d.fuel = "QUARTER"; d.odometer = "1012"; d.driverConfirmed = true
        assertTrue(d.problems().isEmpty())
        assertEquals(true, d.toCommand("c", "s", "t").getBoolean("driverConfirmed"))
        assertEquals("v1", d.toCommand("c", "s", "t").getString("visitId"))
    }

    @Test fun inconsistentReadingsWarnButDoNotBlock() {
        val d = VehicleDepartForm("v1", 1000, "HALF").apply { checkpointId = "g1"; fuel = "FULL"; odometer = "990"; driverConfirmed = true }
        assertTrue(d.problems().isEmpty())
        assertEquals(2, d.cautions().size)
        d.fuel = "QUARTER"; d.odometer = "1000"
        assertTrue(d.cautions().isEmpty())
    }

    @Test fun vehicleResultsNeverClaimApproval() {
        val queued = GateTracks.forVehicle("QUEUED", null)
        assertEquals(listOf("Device", "Audit record"), queued.map { it.title })
        assertEquals(Tone.WAIT, queued[1].tone)
        assertTrue(GateTracks.vehicleAdvice(queued).contains("Do not record it again"))
        val sent = GateTracks.forVehicle("SENT", """{"reference":"VM-20261130-ABCDE","status":"INSIDE"}""")
        assertEquals("VM-20261130-ABCDE", sent[1].value)
        assertEquals(Tone.OK, sent[1].tone)
        assertEquals(Tone.CRITICAL, GateTracks.forVehicle("ATTENTION", "x")[0].tone)
    }
}
