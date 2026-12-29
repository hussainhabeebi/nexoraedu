/**
 * Database client. The ERP runs on Cloudflare D1 through Prisma's D1 adapter.
 * The Worker (src/worker.ts) and the test harness call initDb() with the D1 binding before handling requests.
 *
 * IMPORTANT: on D1, Prisma's own transactions are NOT atomic. Never use prisma.$transaction();
 * use atomic() from lib/db.ts for any change that writes more than one row.
 */
import { PrismaD1 } from '@prisma/adapter-d1';
import { PrismaClient } from '#prisma';

export type D1 = import('@cloudflare/workers-types').D1Database;

let binding: D1 | undefined;
let client: PrismaClient | undefined;

export function initDb(db: D1) {
  if (binding === db && client) return;
  binding = db;
  client = withoutDeletedStudents(new PrismaClient({ adapter: new PrismaD1(db as any) }));
}

/**
 * Deleted students (students.deletedAt set) are hidden from every student read: lists, search, counts, detail
 * pages, portals, reports. A query that names deletedAt itself (e.g. { deletedAt: { not: null } }) is left alone.
 * Rows of other tables that point to a deleted student (history, cancelled payments) stay for audit.
 */
const STUDENT_READS = ['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy'] as const;
function withoutDeletedStudents(base: PrismaClient): PrismaClient {
  const hide = ({ args, query }: { args: any; query: (a: any) => Promise<unknown> }) => {
    const where = args?.where ?? {};
    return query({ ...args, where: 'deletedAt' in where ? where : { ...where, deletedAt: null } });
  };
  return base.$extends({ query: { student: Object.fromEntries(STUDENT_READS.map((op) => [op, hide])) } }) as unknown as PrismaClient;
}

/** The raw D1 binding (used by lib/db.ts for atomic batches). */
export function d1(): D1 {
  if (!binding) throw new Error('Database not initialised (initDb was not called).');
  return binding;
}

/** Prisma client bound to the current D1 database. */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_t, key) {
    if (!client) throw new Error('Database not initialised (initDb was not called).');
    const v = (client as any)[key];
    return typeof v === 'function' ? v.bind(client) : v;
  },
});
