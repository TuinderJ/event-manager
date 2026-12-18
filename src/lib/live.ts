import { useEffect, useState } from 'react';
import { useSpacetimeDB } from 'spacetimedb/react';
import type { DbConnection } from '../module_bindings';

type DbView = DbConnection['db'];
export type TableName = keyof DbView;
export type RowOf<K extends TableName> = DbView[K] extends { iter(): Iterator<infer R> } ? R : never;

interface CacheTable<R> {
  iter(): Iterable<R>;
  onInsert(cb: () => void): void;
  onDelete(cb: () => void): void;
  removeOnInsert(cb: () => void): void;
  removeOnDelete(cb: () => void): void;
}

export function useConnection(): DbConnection | null {
  const { getConnection } = useSpacetimeDB();
  return getConnection() as DbConnection | null;
}

/**
 * Keeps a set of SQL subscriptions alive for the component's lifetime. Pass null to
 * subscribe to nothing. Returns true once the current queries have been applied.
 * The SDK replays subscriptions after reconnecting, so this does not resubscribe
 * when the connection drops.
 */
export function useSubscription(queries: string[] | null): boolean {
  const { getConnection, isActive } = useSpacetimeDB();
  const conn = getConnection() as DbConnection | null;
  const [activeOnce, setActiveOnce] = useState(false);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const key = queries ? queries.join('\n') : null;

  useEffect(() => {
    if (isActive) setActiveOnce(true);
  }, [isActive]);

  useEffect(() => {
    if (!conn || !activeOnce || key === null) return;
    const handle = conn
      .subscriptionBuilder()
      .onApplied(() => setReadyKey(key))
      .onError(ctx => console.error('Subscription error', ctx.event))
      .subscribe(key.split('\n'));
    return () => {
      try {
        handle.unsubscribe();
      } catch {
        // Not applied yet or already ended.
      }
    };
  }, [conn, activeOnce, key]);

  return key !== null && readyKey === key;
}

/** Rows currently in the client cache for a table or view, kept up to date. */
export function useTableRows<K extends TableName>(name: K): readonly RowOf<K>[] {
  const conn = useConnection();
  const [rows, setRows] = useState<readonly RowOf<K>[]>([]);

  useEffect(() => {
    if (!conn) {
      setRows([]);
      return;
    }
    const table = conn.db[name] as unknown as CacheTable<RowOf<K>>;
    let queued = false;
    const refresh = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        setRows(Array.from(table.iter()));
      });
    };
    table.onInsert(refresh);
    table.onDelete(refresh);
    refresh();
    return () => {
      table.removeOnInsert(refresh);
      table.removeOnDelete(refresh);
    };
  }, [conn, name]);

  return rows;
}
