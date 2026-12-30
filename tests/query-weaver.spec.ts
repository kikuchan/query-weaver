import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildDelete,
  buildInsert,
  buildKeys,
  buildUpdate,
  buildUpsert,
  buildValues,
  DELETE_ALL_WITHOUT_FORCE_ERROR,
  isWhereEmpty,
  json,
  OR,
  sql,
  UPDATE_ALL_WITHOUT_FORCE_ERROR,
  WHERE,
  withQueryHelper,
  type QueryResult,
} from '../src';

const queryable = {
  executed: [] as { text: string; values?: unknown[] }[],

  async query(cfg: { text: string; values?: unknown[] }): Promise<QueryResult<object>> {
    queryable.executed.push(cfg);
    return { rows: [{ text: cfg.text, values: cfg.values }], rowCount: 1 };
  },
};
const db = withQueryHelper(queryable);

beforeEach(() => {
  queryable.executed = [];
});

describe('sql tag basics', () => {
  it('embeds values and parameters', () => {
    const foo = 1;
    const bar = 'Bar';
    const query = sql`SELECT * FROM foobar WHERE foo = ${foo} AND bar = ${bar}`;

    expect(query.toString()).toBe("SELECT * FROM foobar WHERE foo = '1' AND bar = 'Bar'");
    expect(query.embed).toBe("SELECT * FROM foobar WHERE foo = '1' AND bar = 'Bar'");
    expect(query.text).toBe('SELECT * FROM foobar WHERE foo = $1 AND bar = $2');
    expect(query.values).toEqual([1, 'Bar']);
  });

  it('AND/OR helper composition', () => {
    const a = 1;
    const b = 'string';
    const c = null;
    const d = 5;
    const e = false;
    const query = String(sql`SELECT * FROM foobar ${WHERE({ a, b, c }, OR({ d, e }))}`);
    expect(query).toBe(
      "SELECT * FROM foobar WHERE ((a = '1') AND (b = 'string') AND (c IS NULL) AND (((d = '5') OR (e = false))))",
    );
  });
});

describe('json injector', () => {
  it.each(["it's", 'a -- b', 'a /* b', 'a $$ b'])('keeps placeholders for JSON containing %s', (name) => {
    const data = { name };
    for (const fragment of [json(data), json`{"name":${name}}`]) {
      const query = sql`SELECT ${fragment}::jsonb AS a, ${1}::int AS b`;
      const payload = JSON.stringify(data);

      expect(query.text).toBe('SELECT $1::jsonb AS a, $2::int AS b');
      expect(query.values).toEqual([payload, 1]);
      const literal = name === "it's" ? `E'{"name":"it''s"}'` : `'${payload}'`;
      expect(query.embed).toBe(`SELECT ${literal}::jsonb AS a, '1'::int AS b`);
    }
  });

  it('keeps nested JSON and literal template text in one parameter', () => {
    const items = [{ notes: ['--', '/*', '$$'] }];
    const data = { name: "it's", items };
    for (const fragment of [json(data), json`{"name":"it's","items":${items}}`]) {
      const query = sql`SELECT ${fragment}, ${2}`;
      expect(query.text).toBe('SELECT $1, $2');
      expect(query.values).toEqual([JSON.stringify(data), 2]);
      expect(query.embed).toBe(`SELECT E'{"name":"it''s","items":[{"notes":["--","/*","$$"]}]}', '2'`);
    }
  });

  it('respects surrounding SQL quotes and comments', () => {
    const query = sql`SELECT '${json("it's")}' /* ${json`"*/"`} */, ${1}`;
    expect(query.text).toBe("SELECT '' /*  */, $1");
    expect(query.values).toEqual([1]);
    expect(query.embed).toBe("SELECT '' /*  */, '1'");
  });

  it('produces correct embedding and parameters', async () => {
    const id = 10;
    const obj = { b: 'string', c: [1, 2, 'X'], d: { e: null, f: undefined } };

    const row1 = await db.getRow(
      sql`SELECT * FROM jsonb_to_record(${json`{ "a": ${obj}, "b": ${id} }`}) AS (a jsonb, b int, c jsonb, d jsonb);`,
    );
    const row2 =
      await db.getRow`SELECT * FROM jsonb_to_record(${json`{ "a": ${obj}, "b": ${id} }`}) AS (a jsonb, b int, c jsonb, d jsonb);`;

    expect(row1).toEqual(row2);
  });
});

describe('WHERE builder', () => {
  it('handles strings, fragments, arrays, and objects', () => {
    const a = 1;
    const d = 5;
    const f = [1, 2, 3, 4, 5];
    const q = sql`SELECT * FROM foobar ${WHERE(
      {
        a: 10,
        b: 'string',
        c: sql`IS UNKNOWN`,
        d: sql`BETWEEN ${a} AND ${d}`,
      },
      'e IS NULL',
      sql`f = ANY (${f})`,
    )}`;
    expect(q.text).toBe(
      'SELECT * FROM foobar WHERE ((a = $1) AND (b = $2) AND (c IS UNKNOWN) AND (d BETWEEN $3 AND $4) AND (e IS NULL) AND (f = ANY ($5)))',
    );
    expect(q.embed).toBe(
      "SELECT * FROM foobar WHERE ((a = '10') AND (b = 'string') AND (c IS UNKNOWN) AND (d BETWEEN '1' AND '5') AND (e IS NULL) AND (f = ANY (ARRAY['1','2','3','4','5'])))",
    );
  });

  it('treats empty arrays as FALSE clauses', () => {
    const clause = WHERE({ tags: [] });

    expect(clause.text).toBe('WHERE ((FALSE))');
    expect(clause.values).toEqual([]);
  });
});

describe('builders', () => {
  it('ignores undefined on INSERT', () => {
    const q = buildInsert('test', { a: undefined, b: 10, c: '20' });
    expect(q.text).toBe('INSERT INTO test (b, c) VALUES ($1, $2)');
    expect(q.embed).toBe("INSERT INTO test (b, c) VALUES ('10', '20')");
  });

  it('generates DO NOTHING when upsert has no update targets', () => {
    const q = buildUpsert('users', { id: 1 }, ['id']);

    expect(q.text).toBe('INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING');
    expect(q.values).toEqual([1]);
  });

  it('throws when array rows lead to mismatched column counts', () => {
    expect(() =>
      buildValues([
        [1, undefined],
        [2, 3],
      ]),
    ).toThrowError();
  });

  it('throws when insert field values array is empty', () => {
    expect(() => buildInsert('users', [])).toThrowError('At least one field value is required.');
  });

  it('throws when insert field values are neither objects nor arrays', () => {
    expect(() => buildInsert('users', 1 as unknown as Record<string, unknown>)).toThrowError(
      'Field values must be arrays or plain objects.',
    );
  });

  it('throws when insert field values mix objects and arrays', () => {
    expect(() => buildInsert('users', [{ id: 1 }, [1]])).toThrowError('All entries must share the same structure.');
  });

  it('throws when buildKeys receives array-based field values', () => {
    expect(() => buildKeys([[1]] as unknown as Record<string, unknown>[])).toThrowError(
      'buildKeys requires FieldValues to be objects.',
    );
  });

  it('throws when update receives no columns to mutate', () => {
    expect(() => buildUpdate('users', {})).toThrowError('buildUpdate requires at least one field to update.');
    expect(() => buildUpdate('users', { id: undefined }, { id: 1 })).toThrowError(
      'buildUpdate requires at least one field to update.',
    );
  });

  it('throws on UPDATE generation when WHERE is empty', () => {
    expect(() => buildUpdate('users', { name: 'a' }, {})).toThrowError(UPDATE_ALL_WITHOUT_FORCE_ERROR);
    expect(() => buildUpdate('users', { name: 'a' }, { id: undefined })).toThrowError(UPDATE_ALL_WITHOUT_FORCE_ERROR);
  });

  it('detects empty WHERE conditions after undefined values are removed', () => {
    expect(isWhereEmpty()).toBe(true);
    expect(isWhereEmpty({})).toBe(true);
    expect(isWhereEmpty({ id: undefined })).toBe(true);
    expect(isWhereEmpty({ id: 1 })).toBe(false);
    expect(isWhereEmpty({ tags: [] })).toBe(false);
  });

  it('throws on DELETE generation when WHERE is empty', () => {
    expect(() => buildDelete('users', {})).toThrowError(DELETE_ALL_WITHOUT_FORCE_ERROR);
    expect(() => buildDelete('users', { id: undefined })).toThrowError(DELETE_ALL_WITHOUT_FORCE_ERROR);
  });

  it('throws when upsert receives no conflict keys', () => {
    expect(() => buildUpsert('users', { id: 1 }, [])).toThrowError('buildUpsert requires at least one conflict key.');
  });
});

describe('comment and quote handling', () => {
  it('skips values inside comments and quoted blocks', () => {
    const v = 'test';
    const q = sql`SELECT * FROM (
    VALUES ('a')
         , (${v})
         /* /*
          *
          * -- nesting */
         , ${v}
          *
          */
         , ($hoge$ $fuge$ $moge$ ${v} ' $hoge$)
         -- , (${v})
         , ('-- ${v} \\'), (${v})
         /* , (${v}) */
         , (E'''/*\\''), (${v})
         , (${v})
  ) tmp`;

    expect(q.text).toBe(`SELECT * FROM (
    VALUES ('a')
         , ($1)
         /* /*
          *
          * -- nesting */
         , 
          *
          */
         , ($hoge$ $fuge$ $moge$  ' $hoge$)
         -- , ()
         , ('--  \\'), ($2)
         /* , () */
         , (E'''/*\\''), ($3)
         , ($4)
  ) tmp`);
  });
});

describe('transactions', () => {
  it('commits nested transactions', async () => {
    await db.begin(async (conn) => {
      await conn.query('DUMMY1');
      await conn.begin(async (conn) => {
        await conn.query('DUMMY2');
      });
      await conn.query('DUMMY3');
      return true;
    });

    expect(db.executed).toStrictEqual([
      { text: 'BEGIN', values: [] },
      { text: 'DUMMY1', values: [] },
      { text: 'DUMMY2', values: [] },
      { text: 'DUMMY3', values: [] },
      { text: 'COMMIT', values: [] },
    ]);
  });

  it('rolls back on error in nested transaction', async () => {
    await expect(
      db.begin(async (conn) => {
        await conn.query('DUMMY1');
        await conn.begin(async (conn) => {
          await conn.query('DUMMY2');
          throw new Error('ERROR');
        });
        await conn.query('DUMMY3');
        return true;
      }),
    ).rejects.toThrowError();

    expect(db.executed).toStrictEqual([
      { text: 'BEGIN', values: [] },
      { text: 'DUMMY1', values: [] },
      { text: 'DUMMY2', values: [] },
      { text: 'ROLLBACK', values: [] },
    ]);
  });
});

describe('delete safety', () => {
  it('throws when DELETE would run without a WHERE condition', async () => {
    await expect(db.delete('users', { id: undefined })).rejects.toThrowError(DELETE_ALL_WITHOUT_FORCE_ERROR);
    expect(db.executed).toStrictEqual([]);
  });
});

describe('update safety', () => {
  it('throws when UPDATE would run without a WHERE condition', async () => {
    await expect(db.update('users', { name: 'a' }, { id: undefined })).rejects.toThrowError(
      UPDATE_ALL_WITHOUT_FORCE_ERROR,
    );
    expect(db.executed).toStrictEqual([]);
  });
});
