import type { SqliteAdapter, PreparedStatement, RunResult } from "./types";

const MAX_STMT_CACHE_SIZE = 500;

export function createBetterSqliteAdapter(db: import("better-sqlite3").Database): SqliteAdapter {
  // Compiling SQL is the largest single cost of admitting a chat request: the handlers call
  // prepare() dozens of times per request with the same few strings. Keep the compiled statements
  // (LRU), as nodeSqliteShared.ts does. SQLite recompiles one by itself after a schema change, and
  // run/get/all reset the statement before they return, so sharing it between callers is safe.
  const stmtCache = new Map<string, PreparedStatement>();

  return {
    driver: "better-sqlite3",

    get open() {
      return db.open;
    },

    get name() {
      return db.name;
    },

    get inTransaction() {
      return db.inTransaction;
    },

    prepare(sql: string): PreparedStatement {
      const cached = stmtCache.get(sql);
      if (cached) {
        stmtCache.delete(sql);
        stmtCache.set(sql, cached);
        return cached;
      }
      const stmt = db.prepare(sql);
      const prepared: PreparedStatement = {
        run: (...params: unknown[]): RunResult => stmt.run(...params) as unknown as RunResult,
        get: (...params: unknown[]): unknown => stmt.get(...params),
        all: (...params: unknown[]): unknown[] => stmt.all(...params),
      };
      if (stmtCache.size >= MAX_STMT_CACHE_SIZE) {
        const oldest = stmtCache.keys().next().value;
        if (oldest !== undefined) stmtCache.delete(oldest);
      }
      stmtCache.set(sql, prepared);
      return prepared;
    },

    exec(sql: string): void {
      db.exec(sql);
    },

    pragma(pragmaStr: string, options?: { simple?: boolean }): unknown {
      return db.pragma(pragmaStr, options);
    },

    transaction<T>(fn: (...args: unknown[]) => T): (...args: unknown[]) => T {
      return db.transaction(fn) as (...args: unknown[]) => T;
    },

    immediate(fn: () => void): void {
      (db.transaction(fn) as unknown as { immediate: () => void }).immediate();
    },

    async backup(destination: string): Promise<void> {
      await db.backup(destination);
    },

    checkpoint(mode = "TRUNCATE"): void {
      try {
        db.pragma(`wal_checkpoint(${mode})`);
      } catch {}
    },

    close(): void {
      stmtCache.clear();
      db.close();
    },

    get raw() {
      return db;
    },
  };
}
