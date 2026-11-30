import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

const spec = yaml.load(readFileSync("docs/openapi/integration-v1.yaml", "utf8")) as {
  openapi: string;
  paths: Record<string, Record<string, unknown>>;
  webhooks: Record<string, Record<string, unknown>>;
  components: {
    schemas: Record<
      string,
      { properties?: Record<string, { enum?: string[] }>; allOf?: unknown[] }
    >;
  };
};

const routeFile = (p: string) =>
  path.join("src/app", p.replace(/\{([^}]+)\}/g, "[$1]"), "route.ts");
const METHODS = ["get", "post", "put", "patch", "delete"];

test("the spec is OpenAPI 3.1", () => assert.match(spec.openapi, /^3\.1\./));

test("every documented path is a real route that exports the documented methods", () => {
  for (const [p, ops] of Object.entries(spec.paths)) {
    const f = routeFile(p);
    assert.ok(existsSync(f), `${p} is documented but ${f} does not exist`);
    const src = readFileSync(f, "utf8");
    for (const m of Object.keys(ops).filter((k) => METHODS.includes(k)))
      assert.match(
        src,
        new RegExp(`export (async function|const) ${m.toUpperCase()}\\b`),
        `${m.toUpperCase()} ${p} is documented but not exported by ${f}`,
      );
  }
});

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const f = path.join(dir, e);
    if (statSync(f).isDirectory()) walk(f, out);
    else if (e === "route.ts") out.push(f);
  }
  return out;
}

test("every inbound and integration route is documented", () => {
  const documented = new Set(Object.keys(spec.paths).map(routeFile));
  for (const root of ["src/app/api/gate/inbound", "src/app/api/integration/v1"])
    for (const f of walk(root))
      assert.ok(documented.has(f), `${f} exists but is not in docs/openapi/integration-v1.yaml`);
});

test("every $ref resolves", () => {
  const text = readFileSync("docs/openapi/integration-v1.yaml", "utf8");
  const doc = yaml.load(text) as Record<string, unknown>;
  const refs = [...text.matchAll(/\$ref: "(#\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length > 20);
  for (const r of refs) {
    let node: unknown = doc;
    for (const part of r.slice(2).split("/")) node = (node as Record<string, unknown>)?.[part];
    assert.ok(node, `unresolved reference ${r}`);
  }
});

test("documented event names are exactly the ones the platform can send", () => {
  const outbox = readFileSync("src/lib/integration/outbox.ts", "utf8");
  const sent = [...outbox.matchAll(/\| "([a-z_.]+\.[a-z_]+)"/g)].map((m) => m[1]).sort();
  const vehicle = (
    spec.components.schemas.VehicleEvent.allOf as { properties?: { event?: { enum?: string[] } } }[]
  ).find((x) => x.properties?.event)!.properties!.event!.enum!;
  const documented = [...vehicle, "security.incident_recorded"].sort();
  assert.deepEqual(sent, documented);
  const gate = readFileSync("src/lib/gate/service.ts", "utf8");
  for (const e of spec.components.schemas.GateDecisionEvent.allOf as {
    properties?: { inventoryEvents?: { items?: { enum?: string[] } } };
  }[])
    for (const name of e.properties?.inventoryEvents?.items?.enum ?? [])
      assert.ok(gate.includes(name), `${name} is documented but never emitted`);
});

test("the handbook examples are real events of the documented type", () => {
  const dir = "docs/examples";
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const e = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
    for (const k of ["deliveryId", "eventId", "event", "schemaVersion", "sequence"])
      assert.ok(k in e, `${f} is missing the envelope field ${k}`);
    assert.equal(e.deliveryId, e.eventId);
    assert.equal(e.schemaVersion, 1);
    assert.equal(
      f.replace(/\.json$/, ""),
      String(e.event).replace(/[._]/g, "-").replace("gate-decision-v1", "gate-decision-v1"),
    );
    assert.ok(
      !JSON.stringify(e).match(/sessionId|deviceId|checkpointId/),
      `${f} leaks an internal id`,
    );
  }
});
