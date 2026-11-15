#!/usr/bin/env node
import { randomBytes, scryptSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [username, password] = process.argv.slice(2);

if (!username || !password) {
  console.error("usage: npm run auth -- <username> <password>");
  process.exit(1);
}

const file = path.resolve(
  process.env.ZC_USERS_FILE ?? ".zero-code/users.json",
);

let data = { version: 1, users: [] };
try {
  data = JSON.parse(await readFile(file, "utf8"));
} catch {
  // First account: start from an empty file.
}

const salt = randomBytes(16).toString("hex");
const hash = scryptSync(password.normalize("NFKC"), salt, 64).toString("hex");
const existing = data.users.find((user) => user.username === username);

if (existing) {
  existing.salt = salt;
  existing.hash = hash;
} else {
  data.users.push({
    username,
    salt,
    hash,
    createdAt: new Date().toISOString(),
  });
}

await mkdir(path.dirname(file), { recursive: true });
await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
console.log(`Password set for "${username}" in ${file}`);
