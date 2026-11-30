-- CreateEnum
CREATE TYPE "VehicleFuel" AS ENUM ('FULL', 'THREE_QUARTER', 'HALF', 'QUARTER', 'RESERVE');

-- CreateEnum
CREATE TYPE "VehicleVisitStatus" AS ENUM ('INSIDE', 'DEPARTED');

-- CreateEnum
CREATE TYPE "VehicleEventKind" AS ENUM ('ARRIVAL', 'DEPARTURE', 'UPDATE');

-- CreateTable
CREATE TABLE "VehicleVisit" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "truckRegistration" TEXT NOT NULL,
    "truckKey" TEXT NOT NULL,
    "trailerRegistration" TEXT,
    "vehicleType" TEXT NOT NULL,
    "driverName" TEXT NOT NULL,
    "driverIdNumber" TEXT,
    "transportCompany" TEXT,
    "purpose" TEXT NOT NULL,
    "destination" TEXT,
    "status" "VehicleVisitStatus" NOT NULL DEFAULT 'INSIDE',
    "previousVisitId" TEXT,
    "arrivedAt" TIMESTAMP(3) NOT NULL,
    "departedAt" TIMESTAMP(3),
    "guardId" TEXT,
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehicleVisit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehicleEvent" (
    "id" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "kind" "VehicleEventKind" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "capturedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fuel" "VehicleFuel",
    "odometerKm" INTEGER,
    "driverConfirmed" BOOLEAN,
    "cargoReference" TEXT,
    "destination" TEXT,
    "note" TEXT,
    "actor" TEXT NOT NULL,
    "commandId" TEXT,
    "flags" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VehicleEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "GateSyncStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "deadAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationAttempt" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "detail" TEXT NOT NULL,
    "httpStatus" INTEGER,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VehicleVisit_reference_key" ON "VehicleVisit"("reference");

-- CreateIndex
CREATE INDEX "VehicleVisit_locationId_status_arrivedAt_idx" ON "VehicleVisit"("locationId", "status", "arrivedAt");

-- CreateIndex
CREATE INDEX "VehicleVisit_truckKey_arrivedAt_idx" ON "VehicleVisit"("truckKey", "arrivedAt");

-- CreateIndex
CREATE INDEX "VehicleVisit_previousVisitId_idx" ON "VehicleVisit"("previousVisitId");

-- CreateIndex
CREATE INDEX "VehicleEvent_visitId_occurredAt_idx" ON "VehicleEvent"("visitId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "VehicleEvent_actor_commandId_key" ON "VehicleEvent"("actor", "commandId");

-- CreateIndex
CREATE INDEX "IntegrationEvent_status_nextAttemptAt_idx" ON "IntegrationEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "IntegrationEvent_deadAt_idx" ON "IntegrationEvent"("deadAt");

-- CreateIndex
CREATE INDEX "IntegrationEvent_type_createdAt_idx" ON "IntegrationEvent"("type", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationEvent_aggregateType_aggregateId_sequence_key" ON "IntegrationEvent"("aggregateType", "aggregateId", "sequence");

-- CreateIndex
CREATE INDEX "IntegrationAttempt_eventId_createdAt_idx" ON "IntegrationAttempt"("eventId", "createdAt");

-- AddForeignKey
ALTER TABLE "VehicleVisit" ADD CONSTRAINT "VehicleVisit_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleEvent" ADD CONSTRAINT "VehicleEvent_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "VehicleVisit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationAttempt" ADD CONSTRAINT "IntegrationAttempt_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "IntegrationEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

