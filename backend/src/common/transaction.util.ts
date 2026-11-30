import { DataSource, QueryRunner } from 'typeorm';

/**
 * Strict transactional context for pooled connections.
 *
 * The failure mode this exists to prevent: `createQueryRunner()` checks a
 * connection OUT of the pool. If `connect()` or `startTransaction()` throws and
 * the `try` block starts *after* them, `release()` is never reached and that
 * connection is gone for good. With a small pool (`extra.max = 10`) a handful of
 * those permanently starves the pool — every later request then times out, which
 * the frontend surfaces as "No Internet / Timeout".
 *
 * Guarantees:
 *  1. `connect()` and `startTransaction()` happen INSIDE the guarded region, so
 *     any failure still falls through to `release()`.
 *  2. `release()` runs exactly once, on every path, and a `release()` failure can
 *     never mask the original error.
 *  3. Rollback is only attempted while a transaction is actually active
 *     (`isTransactionActive`), so a rollback error can never replace the real
 *     cause or hide a successful commit.
 *  4. The connection is released the instant the work commits — callers must not
 *     do unrelated awaits after `withTransaction` returns.
 */
export async function withTransaction<T>(
  dataSource: DataSource,
  work: (manager: QueryRunner['manager']) => Promise<T>,
): Promise<T> {
  const runner: QueryRunner = dataSource.createQueryRunner();
  let acquired = false;
  let transactionStarted = false;

  try {
    await runner.connect();
    acquired = true;

    await runner.startTransaction();
    transactionStarted = true;

    const result = await work(runner.manager);

    // Postgres turns COMMIT of an aborted transaction into a silent ROLLBACK.
    // If `work` swallowed a database error (try/catch around a failing query),
    // the caller would be told "saved" while nothing was. This probe fails in
    // that state, so the error surfaces and the rollback below runs instead.
    try {
      if (typeof (runner as any).query === 'function') await runner.query('SELECT 1');
    } catch (probeError: any) {
      throw new Error(
        `The transaction could not be saved because an earlier database step failed: ${probeError?.message || probeError}`,
      );
    }

    await runner.commitTransaction();
    transactionStarted = false;

    return result;
  } catch (error) {
    if (transactionStarted && runner.isTransactionActive) {
      try {
        await runner.rollbackTransaction();
      } catch {
        // Rollback failure is secondary — never mask the original error.
      }
    }
    throw error;
  } finally {
    if (acquired) {
      try {
        await runner.release();
      } catch {
        // Release failure is secondary — the caller's outcome is already decided.
      }
    }
  }
}

/**
 * Run `fn` inside a SAVEPOINT of the caller's transaction, so a failure that
 * the caller deliberately tolerates (try/catch around an optional step) rolls
 * back only that step and leaves the outer transaction usable. Without it, one
 * failed statement aborts the whole Postgres transaction. Outside a
 * transaction (no manager) `fn` simply runs.
 */
export async function withSavepoint<T>(
  manager: { query?: (sql: string) => Promise<any> } | null | undefined,
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!manager || typeof manager.query !== 'function') return fn();
  const sp = `sp_${name.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  await manager.query(`SAVEPOINT ${sp}`);
  try {
    const result = await fn();
    await manager.query(`RELEASE SAVEPOINT ${sp}`);
    return result;
  } catch (error) {
    try {
      await manager.query(`ROLLBACK TO SAVEPOINT ${sp}`);
    } catch {
      // The original error is what matters.
    }
    throw error;
  }
}
