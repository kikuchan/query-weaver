---
name: query-weaver
description: Write and review TypeScript or JavaScript database code using query-weaver. Use when building SQL templates, composing dynamic conditions, implementing CRUD or upserts, choosing query result helpers, or managing transactions with query-weaver and pg.
---

# Query Weaver

Use Query Weaver to compose parameterized SQL and optionally execute it through a query helper. The examples below target PostgreSQL with `pg`.

## Workflow

1. Check the project's installed `query-weaver` version and existing database setup. Reuse its pool or client.
2. Choose `sql` for custom SQL, `buildInsert` / `buildUpdate` / `buildDelete` / `buildUpsert` for reusable statements, or the corresponding database helpers to execute immediately.
3. Interpolate values, compose fragments, and use `ident` for dynamic identifiers.
4. Choose a result helper based on the required return shape.
5. For multi-statement transactions, use the connection supplied to `begin`.

See [the API reference](references/api.md) for signatures, edge cases, adapters, and less common utilities. Use the installed type declarations to resolve version differences. Import public APIs from `query-weaver`.

## Build and execute SQL

```ts
import pg from 'pg';
import { sql, withQueryHelper } from 'query-weaver';

const pool = new pg.Pool();
const db = withQueryHelper(pool);
const id = 42;

// A query fragment can also be passed directly to an existing pg pool/client.
const query = sql`SELECT id, name FROM users WHERE id = ${id}`;
const result = await pool.query(query);
// query.text: SELECT id, name FROM users WHERE id = $1
// query.values: [42]

type User = { id: number; name: string };
const user = await db.getRow<User>`SELECT id, name FROM users WHERE id = ${id}`;
// User | undefined
```

Close a pool when its owning application or script shuts down, not after each query.

- Keep interpolations outside SQL quotes: use `name = ${name}`, not `name = '${name}'`. Interpolations inside SQL strings or comments do not bind values.
- For patterns, bind the whole value: `` sql`name ILIKE ${`%${term}%`}` ``.
- Execute fragments or their `text` and `values`. Treat `embed` and `String(query)` as debugging representations; their serialization can differ from the driver's.
- Compose fragments directly; do not stringify them before embedding in another query.
- `sql(value)` binds a value; it does not parse a SQL string.

## Values, identifiers, and SQL syntax

```ts
import { ident, sql } from 'query-weaver';

const table = 'public.users';
const column = 'name';
const name = 'Ada';
const query = sql`SELECT ${ident(column)} FROM ${ident(table)} WHERE name = ${name}`;
```

`ident` handles dotted names as separate identifier components. Ordinary `${table}` would bind a value instead of an identifier. Builders already escape table names and object keys as identifiers.

Use SQL fragments for syntax selected by application logic:

```ts
const direction = descending ? sql`DESC` : sql`ASC`;
const query = sql`SELECT id FROM users ORDER BY id ${direction}`;
```

`raw`, string arguments to condition builders, builder appendix strings, and strings passed to `append` / `push` are raw SQL. Use these for trusted SQL syntax; bind external values through `sql` instead.

## Compose conditions

```ts
import { LIMIT, OFFSET, OR, WHERE, sql } from 'query-weaver';

const query = sql`
  SELECT id, name FROM users
  ${WHERE(
    { tenant_id: tenantId, deleted_at: null, id: ids },
    OR({ name: sql`ILIKE ${pattern}` }, { email: sql`ILIKE ${pattern}` }),
    minimumAge === undefined ? undefined : sql`age >= ${minimumAge}`,
  )}
  ORDER BY id
  ${LIMIT(pageSize)} ${OFFSET(offset)}
`;
```

- Object scalar values produce equality conditions; `null` produces `IS NULL`.
- An object field whose value is `undefined` is omitted. An empty `WHERE` produces no clause.
- An array field produces `= ANY (...)` with one array parameter; an empty array produces `FALSE`.
- A fragment field follows the column directly: `` { age: sql`>= ${18}` } ``. Include the operator in that fragment.
- `AND` / `OR` group predicates without adding `WHERE`; `WHERE` / `WHERE_OR` add it.
- Do not let required filters silently become `undefined`.

For a placeholder list, use ``sql`id IN (${sql(...ids).join()})` `` only when `ids` is nonempty. For PostgreSQL array membership, `WHERE({ id: ids })` also handles an empty array.

## Insert, update, delete, and upsert

```ts
import { buildInsert, sql } from 'query-weaver';

const insertQuery = buildInsert('users', { name: 'Ada' }, 'RETURNING id');
const inserted = await db.getRow<{ id: number }>(insertQuery);

await db.insert('users', [{ name: 'Ada' }, { name: 'Grace' }]);
await db.update('users', { name: 'Ada Lovelace' }, { id: userId });
await db.delete('sessions', { expires_at: sql`< NOW()` });
await db.upsert('users', { id: userId, name: 'Ada' }, ['id'], 'RETURNING *');
```

- Builders return fragments; database CRUD helpers return query results, not a single row.
- Use named exports such as `buildInsert`. There are no `sql.insert`, `sql.update`, `sql.delete`, `sql.keys`, or `sql.values` methods in this API.
- UPDATE and DELETE require a nonempty predicate. Pass `{ id: userId }` or an `AND` / `OR` fragment, not an already prefixed `WHERE(...)` fragment.
- All-`undefined` updates and empty UPDATE / DELETE conditions throw. If an operation intentionally affects every row, express that explicitly with `sql`.
- Bulk rows must have the same keys after omitting `undefined`; an empty batch throws. Skip empty batches at the call site.
- Upsert requires conflict keys. It updates every supplied non-conflict column, or uses `DO NOTHING` if none exist.

## Select the result shape

| Helper | Result |
| --- | --- |
| `db.query<T>(query)` | Query result with `rows` and `rowCount` |
| `db.getRows<T>(query)` | `T[]` |
| `db.getRow<T>(query)` | First row, or `undefined` |
| `db.getOne<T>(query)` | First value of the first row, or `undefined` |
| `db.getCount(query)` / `db.exec(query)` | `rowCount` |

These helpers also accept tagged templates. `getRow` does not enforce uniqueness or add `LIMIT 1`. `getCount` does not extract `COUNT(*)`; use `getOne` for that and account for the driver's numeric decoding. Type parameters describe expected results and do not perform runtime validation or conversion.

## Transactions

```ts
await db.begin(async (tx) => {
  await tx.update('accounts', { balance: sql`balance - ${amount}` }, { id: fromId });
  await tx.update('accounts', { balance: sql`balance + ${amount}` }, { id: toId });
  await tx.insert('transfers', { from_id: fromId, to_id: toId, amount });
});
```

Use `tx` for every operation in the callback. Success commits and returns the callback result; a thrown error rolls back. Let failures propagate when rollback is required. A `pg.Pool` connection is acquired and released automatically. Nested `tx.begin` calls reuse the outer transaction; they do not create savepoints or independent rollback boundaries.

## JSON

```ts
import { json, sql } from 'query-weaver';

const payload = { theme: 'dark', flags: [1, 2] };
const query = sql`UPDATE users SET settings = ${json(payload)}::jsonb WHERE id = ${userId}`;
```

`json(payload)` binds serialized JSON. The template form, such as ``json`{"theme": ${theme}}` ``, serializes interpolated JSON values; do not add quotes around those interpolations.
