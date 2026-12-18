// Creates an owner login from the command line (for the first owner, or if
// everyone is locked out). Prints a temporary password, which must be
// changed at the first login.
//   node scripts/create-owner.js you@example.com First Last
const { pool, migrate } = require("../lib/db");
const users = require("../lib/users");
const auth = require("../lib/auth");

(async () => {
  const [email, firstName, lastName] = process.argv.slice(2);
  if (!email || !firstName || !lastName) {
    console.error("Usage: node scripts/create-owner.js EMAIL FIRST LAST");
    process.exit(2);
  }
  await migrate();
  let user = await users.findByEmail(email);
  if (user && user.role !== "owner") {
    console.error(`${email} already has a ${user.role} account. Use another email.`);
    process.exit(1);
  }
  if (!user) user = await users.create({ role: "owner", email, firstName, lastName });
  else await users.update(user.id, { active: true });
  const password = auth.temporaryPassword();
  await auth.setPassword(user.id, password, { mustChange: true });
  await auth.endUserSessions(user.id);
  console.log(`Owner login: ${user.email}\nTemporary password: ${password}\nLog in at /admin and choose your own password.`);
  await pool.end();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
