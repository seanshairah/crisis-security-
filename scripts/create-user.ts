// Create a portal login directly in a database, for when nobody can sign in yet.
//
//   DATABASE_URL='<the database to change>' npx tsx scripts/create-user.ts <email> <name> <ADMIN|SUPER_ADMIN|SUPERVISOR>
//
// The password is read from the CREATE_USER_PASSWORD environment variable, never from the command line,
// so it does not land in shell history or process listings. It must be at least 12 characters, the
// same rule the portal enforces. An existing email is left alone: use scripts/set-password.ts for that.
import { config } from "dotenv";
config();
import { db } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";

async function main() {
  const [email, name, role] = process.argv.slice(2);
  const password = process.env.CREATE_USER_PASSWORD ?? "";
  if (!email || !name || !["ADMIN", "SUPER_ADMIN", "SUPERVISOR"].includes(role ?? ""))
    throw new Error("usage: create-user.ts <email> <name> <ADMIN|SUPER_ADMIN|SUPERVISOR>");
  if (password.length < 12) throw new Error("Set CREATE_USER_PASSWORD to at least 12 characters.");
  const normalised = email.trim().toLowerCase();
  if (await db.user.findUnique({ where: { email: normalised } }))
    throw new Error(`${normalised} already exists; nothing changed.`);
  const u = await db.user.create({
    data: {
      email: normalised,
      name,
      role: role as "ADMIN" | "SUPER_ADMIN" | "SUPERVISOR",
      passwordHash: await hashPassword(password),
    },
  });
  console.log(`Created ${u.role} ${u.email}. Ask them to change the password after signing in.`);
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
