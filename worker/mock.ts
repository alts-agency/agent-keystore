// In development without the Cloudflare settings, and with CF_MOCK=1, the console still has to work: values land in D1 as store
// names and bindings, exactly what Cloudflare would keep, and deletes remove them again. A duplicate here copies the
// pointer, not a value — there is no value in this database to copy, and that is the point.

import { CloudflareError, takenName, type Found, type Place, type ValueLayer } from './cloudflare'

/** The stand-in knows names only, so no Worker or project is ever missing here. */
async function lookFor(db: D1Database, script: string, name: string): Promise<Found> {
  const row = await db.prepare('SELECT 1 AS present FROM mock_bindings WHERE script = ? AND name = ?').bind(script, name).first()
  return row ? 'there' : 'no_name'
}

export function mockValueLayer(db: D1Database, now: () => string = () => new Date().toISOString()): ValueLayer {
  const place = (id: string, name: string): Place => ({ secretId: id, secretName: name })

  async function find(id: string): Promise<{ id: string; name: string } | null> {
    return db.prepare('SELECT id, name FROM mock_store WHERE id = ?').bind(id).first<{ id: string; name: string }>()
  }

  /** A value write that fails is Cloudflare refusing the value. */
  const refused = (error: Error): never => {
    throw new CloudflareError(error.message, 400)
  }

  return {
    async write(script, binding, secretName, _value, existing, mayTakeOver) {
      let target = existing
      if (target) {
        const row = await find(target.secretId)
        if (!row) target = undefined
        // The value write of a secret that is already placed (a PATCH on the real store).
        else await db.prepare('UPDATE mock_store SET pushed_at = ? WHERE id = ?').bind(now(), target.secretId).run().catch(refused)
      }
      if (!target) {
        // As on the real store, a name is held once.
        const left = await db.prepare('SELECT id FROM mock_store WHERE name = ?').bind(secretName).first<{ id: string }>()
        if (left) {
          if (!(await mayTakeOver?.())) throw takenName(secretName)
          target = place(left.id, secretName)
        } else {
          const id = `mst_${crypto.randomUUID()}`
          await db
            .prepare('INSERT INTO mock_store (id, name, pushed_at) VALUES (?, ?, ?)')
            .bind(id, secretName, now())
            .run()
            .catch(refused)
          target = place(id, secretName)
        }
      }
      try {
        await db
          .prepare(
            `INSERT INTO mock_bindings (script, name, pushed_at) VALUES (?, ?, ?)
             ON CONFLICT (script, name) DO UPDATE SET pushed_at = excluded.pushed_at`,
          )
          .bind(script, binding, now())
          .run()
      } catch (error) {
        const failed = new CloudflareError((error as Error).message, 400)
        failed.stored = target
        throw failed
      }
      return target
    },

    async duplicate(script, binding, from, secretName) {
      const source = await find(from.secretId)
      if (!source) throw new Error('the source secret is not in the store')
      const id = `mst_${crypto.randomUUID()}`
      await db
        .prepare('INSERT INTO mock_store (id, name, pushed_at) VALUES (?, ?, ?)')
        .bind(id, secretName, now())
        .run()
      await db
        .prepare(
          `INSERT INTO mock_bindings (script, name, pushed_at) VALUES (?, ?, ?)
           ON CONFLICT (script, name) DO UPDATE SET pushed_at = excluded.pushed_at`,
        )
        .bind(script, binding, now())
        .run()
      return place(id, secretName)
    },

    async remove(script, binding, existing) {
      await db.prepare('DELETE FROM mock_bindings WHERE script = ? AND name = ?').bind(script, binding).run()
      if (existing) await db.prepare('DELETE FROM mock_store WHERE id = ?').bind(existing.secretId).run()
    },

    async listed(script, binding) {
      const row = await db
        .prepare('SELECT 1 AS present FROM mock_bindings WHERE script = ? AND name = ?')
        .bind(script, binding)
        .first<{ present: number }>()
      return Boolean(row)
    },

    look: (script, name) => lookFor(db, script, name),
  }
}

/**
 * The stand-in for one environment of a Pages project: the variable's name is kept as a binding row under
 * "<project> (<environment>)", and no store secret exists, as with the real Pages layer.
 */
export function mockPagesLayer(
  db: D1Database,
  pagesEnv: 'production' | 'preview',
  now: () => string = () => new Date().toISOString(),
): ValueLayer {
  const where = (project: string) => `${project} (${pagesEnv})`
  return {
    async write(project, binding) {
      await db
        .prepare(
          `INSERT INTO mock_bindings (script, name, pushed_at) VALUES (?, ?, ?)
           ON CONFLICT (script, name) DO UPDATE SET pushed_at = excluded.pushed_at`,
        )
        .bind(where(project), binding, now())
        .run()
      return null
    },

    async duplicate() {
      throw new CloudflareError('Cloudflare cannot copy a value into or out of a Pages project', 0)
    },

    async remove(project, binding) {
      await db.prepare('DELETE FROM mock_bindings WHERE script = ? AND name = ?').bind(where(project), binding).run()
    },

    async listed(project, binding) {
      const row = await db
        .prepare('SELECT 1 AS present FROM mock_bindings WHERE script = ? AND name = ?')
        .bind(where(project), binding)
        .first<{ present: number }>()
      return Boolean(row)
    },

    look: (project, name) => lookFor(db, where(project), name),
  }
}
