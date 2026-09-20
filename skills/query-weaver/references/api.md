# Query Weaver API reference

This reference describes the public API in `query-weaver` version `0.2.0-alpha.6`. Check the installed declarations when using a different version. Examples primarily target PostgreSQL; alternate placeholder formats do not translate SQL dialects.

## Fragments and serialization

| API | Behavior |
| --- | --- |
| ``sql`... ${value} ...` `` | Bind ordinary values; compose Query Weaver fragments inline |
| `sql(...values)` | Build a sequence of bound values/fragments; use `.join()` for separators |
| `ident(name)` | Escape identifier components separated by `.` |
| `raw(...parts)` | Insert raw SQL; array inputs are recursively composed |
| `json(value)` | Serialize a JSON value and bind the serialized string |
| ``json`{"key": ${value}}` `` | Compose JSON text, serialize interpolated values, and bind the result |
| `isQueryFragment(value)` | Recognize this library's fragment instances |

Fragment output properties:

- `text`: SQL with `$1`, `$2`, ... placeholders.
- `values`: ordered parameters, including parameters from nested fragments.
- `sql`: SQL with `?` placeholders.
- `statement`: SQL with `:1`, `:2`, ... placeholders.
- `embed`: SQL with literals embedded for debugging.
- `toString()` / `String(fragment)`: embedded representation by default.

An interpolated `undefined` contributes no fragment or parameter; it is not SQL `NULL`. `null` is a bound value. An interpolated array is one bound value, not a list of placeholders. For an explicit list, use `sql(...values).join()` and handle the empty case.

Interpolation inside a quoted SQL string, dollar-quoted body, or SQL comment does not bind a value. Keep values outside these contexts. A plain object with `text` and `values` can be executed by the query helper, but it is not recognized as a composable Query Weaver fragment.

`ident('public.users')` escapes the schema and table separately. Do not use `ident('*')` for a wildcard; keep `*` in the SQL template.

### Mutable fragment formatting

`QueryFragments` supports the following chainable methods, which mutate and return the same instance:

| Method | Behavior |
| --- | --- |
| `append(...parts)` / `push(...parts)` | Add fragments or **raw SQL strings**; omit `undefined` |
| `join(glue = ', ')` | Set separator between nonempty children |
| `prefix(prefix = ' ')` | Set prefix for nonempty output |
| `suffix(suffix = ' ')` | Set suffix for nonempty output |
| `empty(empty = '')` | Set output when no children render text |
| `setSewingPattern(prefix = '', glue = '', suffix = '', empty = '')` | Set all four formatting strings |

Use fresh fragments if later mutation would affect another composed query. Formatting strings are raw SQL. A tagged SQL template is treated as one child, so `.join()` does not insert separators between its internal template pieces.

## Conditions

`WhereArg` is a raw SQL string, field-value object, Query Weaver fragment, `undefined`, or a recursively nested array of these.

| API | Composition |
| --- | --- |
| `WHERE(...conditions)` / `WHERE_AND(...)` | AND predicates with a `WHERE` prefix |
| `WHERE_OR(...conditions)` | OR predicates with a `WHERE` prefix |
| `AND(...conditions)` | Grouped AND predicates without `WHERE` |
| `OR(...conditions)` | Grouped OR predicates without `WHERE` |
| `buildClauses(...conditions)` | Unprefixed clause fragments; configure joining before use |
| `isWhereEmpty(...conditions)` | Whether clause construction produces empty SQL text |

Lowercase aliases: `where`, `where_and`, `where_or`, `and`, `or`.

Object field rules:

| Value | Predicate |
| --- | --- |
| Scalar | `column = $n` |
| `null` | `column IS NULL` |
| `undefined` | Omitted |
| Nonempty array | `column = ANY ($n)`, binding the whole array |
| Empty array | `FALSE` |
| Fragment | `column <fragment>`; supply the operator yourself |

For example, `` WHERE({ score: sql`>= ${10}`, deleted_at: null }) `` composes comparison and null predicates. Arrays of conditions flatten into the surrounding builder; use `AND` / `OR` for logical grouping. Empty condition groups render an empty string.

## CRUD builders

All builders return `QueryFragments`. `FieldValues` is `Record<string, unknown>`. Table names and object keys are escaped as identifiers. Optional `appendix` accepts a trusted SQL string or fragment, for example `'RETURNING *'` or `` sql`RETURNING ${ident(column)}` ``.

| Builder | Arguments |
| --- | --- |
| `buildInsert` | `(table: string, rows: FieldValues \| FieldValues[], appendix?)` |
| `buildUpdate` | `(table: string, fields: FieldValues, where?: WhereArg, appendix?)` |
| `buildDelete` | `(table: string, where?: WhereArg, appendix?)` |
| `buildUpsert` | `(table: string, rows: FieldValues \| FieldValues[], conflictKeys: string[], appendix?)` |
| `buildKeys` | `(rows: FieldValues \| FieldValues[])` → parenthesized identifier list |
| `buildValues` | `(rows: (FieldValues \| unknown[])[])` → `VALUES (...)` tuples |

`buildUpdate` and `buildDelete` throw for empty conditions even though their `where` parameters are optional in the declaration. They add `WHERE` themselves. `buildUpdate` also throws if no assignments remain after skipping `undefined`.

Bulk inputs must be nonempty and use the same structure: all objects with the same keys, or (for `buildValues`) all arrays with matching retained positions. `undefined` entries are removed before validation. Object key order can differ across rows; values are aligned using the first row's key order. Provide at least one actual field for valid INSERT SQL; use an explicit SQL template for `DEFAULT VALUES`.

`buildUpsert` requires a nonempty conflict-key array. Supplied non-conflict fields become `column = EXCLUDED.column` assignments. If there are none, the action is `DO NOTHING`. Database constraints must support the conflict target. Use custom `sql` for partial conflict targets or specialized conflict updates.

There are no builder methods attached to `sql`; use the named exports above.

## Other SQL utilities

- `LIMIT(value)` / `OFFSET(value)` accept a number, string, `null`, or `undefined`. Nullish inputs produce an empty fragment. Other inputs are converted with `Number`; values satisfying `>= 0` are bound, otherwise omitted. Validate integer pagination inputs at the application boundary.
- `UNION(...parts)` / `UNION_ALL(...parts)` join fragments or raw strings with the corresponding SQL operator. Pass fragments for parameterized operands.
- `pgIdent(string)` and `pgString(value)` return escaped strings used by serialization. Prefer `ident` and bound values when constructing application queries.

## Query execution

`withQueryHelper(db, options?)` returns a proxy that supplies helper methods and forwards other properties and methods to the wrapped object. `new QueryHelper(db, options).wrap()` is the explicit equivalent.

`query`, `getRows`, `getRow`, `getOne`, `getCount`, and `exec` accept:

```ts
await db.query`SELECT id FROM users WHERE id = ${id}`;
await db.query(sql`SELECT id FROM users WHERE id = ${id}`);
await db.query('SELECT id FROM users WHERE id = $1', [id]);
await db.query({ text: 'SELECT id FROM users WHERE id = $1', values: [id] });
```

| Method | Return value |
| --- | --- |
| `query<T>` | Query result, including `rows: T[]` and numeric `rowCount` |
| `getRows<T>` | All rows as `T[]` |
| `getRow<T>` | First row as `T \| undefined`; no cardinality check |
| `getOne<T = unknown>` | First property value of the first row as `T \| undefined` |
| `getCount` / `exec` | Numeric `rowCount` |

If the driver does not supply a numeric `rowCount`, the helper substitutes `rows.length` (or zero). `getCount` on `SELECT COUNT(*)` generally returns one, the number of result rows. Use `getOne<string>` for PostgreSQL's default `COUNT(*)` decoding, or a type matching the configured driver parser.

`db.insert`, `db.update`, `db.delete`, and `db.upsert` execute the corresponding builders with the same arguments and return query results. Unlike the builders' declarations, `db.update` and `db.delete` require the `where` argument. To return one inserted row, pass a builder with `RETURNING` to `getRow`.

### Options and hooks

`QueryHelperOptions` provides:

- `beforeQuery(config)`, `afterQuery(config, result)`, `onError(config, error)`: synchronous hooks around helper queries. `onError` observes execution errors; errors are rethrown.
- `connect(db)`: asynchronously acquire a connection for `begin`.
- `release(connection)`: release it afterward.

An additional `query(config)` option overrides execution; it is called with the underlying object as `this` and must return a promise for `{ rows, rowCount? }`. `config` has `text`, `values`, and optional `embed`, `sql`, and `statement`. The original query result is returned by `query`; `afterQuery` receives the selected `command`, `rowCount`, and `rows` fields. Transaction control statements bypass these query hooks.

### Transactions

```ts
const result = await db.begin(async (tx) => {
  return await tx.getOne(sql`SELECT 1`);
});

await db.begin({ role: 'app_user' }, async (tx) => {
  await tx.insert('events', { kind: 'example' });
});
```

- `begin(callback)` and `begin(options, callback)` return the callback's result.
- Options: `transaction?: boolean` (defaults to enabled), `role?: string`.
- `transaction: false` skips BEGIN / COMMIT / ROLLBACK while retaining the connection scope.
- A recognized `pg.Pool` automatically uses `connect()` and `release()`. A connected client can be used directly. Supply connection callbacks for other pool types as needed.
- Nested calls on the callback's helper reuse the same transaction and ignore nested transaction/role options. They do not create savepoints. Catching an inner error is not a partial rollback mechanism.

### Adapters

For a database object without the expected query-config API, pass an adapter:

```ts
import { QueryHelper, withQueryHelper } from 'query-weaver';

const db = withQueryHelper(prisma, { query: QueryHelper.prisma });
```

| Adapter | Execution and limitations |
| --- | --- |
| `QueryHelper.prisma` | Calls `$queryRawUnsafe(text, ...values)` with parameters; supports statements returning rows |
| `QueryHelper.typeorm` | Calls `query(text, values)` and normalizes rows or `[rows, count]` |
| `QueryHelper.sqlite` | Calls `prepare(config.sql || config.text).all(...values)`; row-returning statements |

Adapters normalize query execution only. Verify the underlying driver's connection and transaction model before using `begin`. PostgreSQL-specific syntax such as `ANY`, array literals, casts, and role switching is not rewritten for other databases.
