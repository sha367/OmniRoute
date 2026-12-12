import { test, describe } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";

const { createBetterSqliteAdapter } =
  await import("../../../src/lib/db/adapters/betterSqliteAdapter.ts");

function open() {
  const db = new Database(":memory:");
  let compiled = 0;
  const original = db.prepare.bind(db);
  (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql) => {
    compiled += 1;
    return original(sql);
  };
  return { adapter: createBetterSqliteAdapter(db), compiled: () => compiled };
}

describe("betterSqliteAdapter statement cache", () => {
  test("compiles the same SQL once and keeps binding fresh parameters", () => {
    const { adapter, compiled } = open();
    adapter.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT)");
    const before = compiled();
    for (const v of ["a", "b", "c"]) adapter.prepare("INSERT INTO t (val) VALUES (?)").run(v);
    assert.equal(compiled() - before, 1);
    const val = (id: number) =>
      (adapter.prepare("SELECT val FROM t WHERE id = ?").get(id) as { val: string } | undefined)?.val;
    assert.deepEqual([val(1), val(3), val(9), val(2)], ["a", "c", undefined, "b"]);
    adapter.close();
  });

  test("a cached SELECT * sees a column added later, and a dropped table can be recreated", () => {
    const { adapter } = open();
    adapter.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)");
    adapter.prepare("INSERT INTO t (id) VALUES (?)").run(1);
    const all = () => adapter.prepare("SELECT * FROM t").all();
    assert.deepEqual(all(), [{ id: 1 }]);
    adapter.exec("ALTER TABLE t ADD COLUMN extra TEXT DEFAULT 'x'");
    assert.deepEqual(all(), [{ id: 1, extra: "x" }]);
    assert.equal(adapter.prepare("PRAGMA table_info(t)").all().length, 2);
    adapter.exec("DROP TABLE t");
    assert.throws(all, /no such table/);
    adapter.exec("CREATE TABLE t (name TEXT)");
    adapter.prepare("INSERT INTO t (name) VALUES (?)").run("n");
    assert.deepEqual(all(), [{ name: "n" }]);
    adapter.close();
  });

  test("a statement that threw works on the next call", () => {
    const { adapter } = open();
    adapter.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)");
    const insert = () => adapter.prepare("INSERT INTO t (id) VALUES (?)");
    insert().run(1);
    assert.throws(() => insert().run(1), /UNIQUE/);
    assert.equal(insert().run(2).changes, 1);
    adapter.close();
  });

  test("stays bounded when the SQL text varies", () => {
    const { adapter, compiled } = open();
    adapter.prepare("SELECT 0 AS n").get();
    for (let i = 1; i <= 600; i++) adapter.prepare(`SELECT ${i} AS n`).get();
    const before = compiled();
    assert.deepEqual(adapter.prepare("SELECT 0 AS n").get(), { n: 0 });
    assert.equal(compiled() - before, 1, "the oldest statement was evicted");
    adapter.prepare("SELECT 600 AS n").get();
    assert.equal(compiled() - before, 1, "a recent one was not");
    adapter.close();
  });
});
