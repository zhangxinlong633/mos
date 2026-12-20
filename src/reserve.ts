import { getRecord, putRecord, scanRecordKeys, type SystemEnv } from "./client.ts";

export type Reservation = {
  id: string;
  namespace: string;
  cpu?: number;
  gpu?: number;
  until: number;
};

export async function writeReservation(env: SystemEnv, namespace: string, row: Reservation): Promise<void> {
  await putRecord(env, namespace, `reserve/${row.id}`, JSON.stringify(row));
}

export async function liveReservations(env: SystemEnv, namespace: string, now = Date.now()): Promise<Reservation[]> {
  const keys = await scanRecordKeys(env, namespace, "reserve/", 200).catch(() => [] as string[]);
  const out: Reservation[] = [];
  for (const key of keys) {
    const raw = await getRecord(env, namespace, key);
    if (!raw) continue;
    const row = JSON.parse(raw) as Reservation;
    if (row.until > now) out.push(row);
  }
  return out;
}

export function reservedNeed(rows: Reservation[]): { cpu: number; gpu: number } {
  return rows.reduce((sum, row) => ({ cpu: sum.cpu + (row.cpu ?? 0), gpu: sum.gpu + (row.gpu ?? 0) }), { cpu: 0, gpu: 0 });
}
