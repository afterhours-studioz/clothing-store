import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { connection } from 'next/server'
import { types, type Product, type ProductType } from '@/data/catalog'
import { samples } from '@/data/samples'
import type { Message } from './message'

/** Everything the shop owns lives in this one folder. Back it up by copying it. */
export const storage = process.env.DATA_DIR || join(/* turbopackIgnore: true */ process.cwd(), 'storage')

/** What the admin sees: a product, plus what customers are not told. */
export type Stock = Product & { hidden: boolean; photos: string; sample: boolean }
export type Draft = Pick<Product, 'type' | 'name' | 'short' | 'price' | 'line' | 'sizes' | 'details'> & { photos: string; hidden: boolean }

type Row = {
  id: string
  type: ProductType
  name: string
  short: string
  price: number
  line: string
  sizes: string
  details: string
  variant: string | null
  photos: string
  hidden: number
  position: number
}

/** Stands in for a photo folder on the sample products, whose pictures ship with the site. */
export const SAMPLE = 'sample'

const held = globalThis as { shopDb?: DatabaseSync }

function db() {
  if (held.shopDb) return held.shopDb
  mkdirSync(storage, { recursive: true })
  const d = new DatabaseSync(join(storage, 'shop.db'))
  d.exec('PRAGMA busy_timeout = 4000; PRAGMA journal_mode = WAL;')
  d.exec('BEGIN IMMEDIATE')
  const { user_version: version } = d.prepare('PRAGMA user_version').get() as { user_version: number }
  if (version === 0) {
    d.exec(`CREATE TABLE products (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, short TEXT NOT NULL, price INTEGER NOT NULL,
      line TEXT NOT NULL, sizes TEXT NOT NULL, details TEXT NOT NULL, variant TEXT, photos TEXT NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL
    )`)
    const add = d.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
    samples.forEach((s, i) =>
      add.run(s.id, s.type, s.name, s.short, s.price, s.line, JSON.stringify(s.sizes), JSON.stringify(s.details), s.variant ?? null, SAMPLE, i),
    )
  }
  if (version < 2) {
    d.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, sent INTEGER NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, body TEXT NOT NULL)')
    d.exec('PRAGMA user_version = 2')
  }
  d.exec('COMMIT')
  return (held.shopDb = d)
}

function picturesOf(r: Row): Pick<Product, 'front' | 'back' | 'art' | 'variant'> {
  if (r.photos === SAMPLE && r.variant)
    return { front: `/sneakers/${r.variant}-side.webp`, back: `/sneakers/${r.variant}-turn.webp`, variant: r.variant }
  const at = r.photos === SAMPLE ? `/garments/${r.id}-` : `/photos/${r.photos}/`
  const art = { front: `${at}front.webp`, frontNormal: `${at}front-n.webp`, back: `${at}back.webp`, backNormal: `${at}back-n.webp`, shape: `${at}shape.png` }
  return types[r.type].kind === 'sneakers'
    ? { front: `${at}tile-front.webp`, back: `${at}tile-back.webp`, art }
    : { front: art.front, back: art.back, art }
}

const toProduct = (r: Row): Product => ({
  id: r.id,
  type: r.type,
  kind: types[r.type].kind,
  clips: types[r.type].clips,
  name: r.name,
  short: r.short,
  price: r.price,
  line: r.line,
  sizes: JSON.parse(r.sizes),
  details: JSON.parse(r.details),
  ...picturesOf(r),
})
const toStock = (r: Row): Stock => ({ ...toProduct(r), hidden: !!r.hidden, photos: r.photos, sample: r.photos === SAMPLE })

const rows = () => db().prepare('SELECT * FROM products ORDER BY position, id').all() as unknown as Row[]

/** What customers can buy, in shop order. */
export async function onSale(): Promise<Product[]> {
  await connection()
  return rows().filter((r) => !r.hidden).map(toProduct)
}

export const allStock = () => rows().map(toStock)
export const stockById = (id: string) => {
  const r = db().prepare('SELECT * FROM products WHERE id = ?').get(id) as unknown as Row | undefined
  return r && toStock(r)
}

/** "Heavy Boxy Tee" becomes heavy-boxy-tee, or heavy-boxy-tee-2 if that is taken. It never changes, so links keep working. */
function freeId(name: string) {
  const base = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-|-$/g, '') || 'product'
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`
    if (!stockById(id)) return id
  }
}

export function addProduct(p: Draft) {
  const id = freeId(p.name)
  const { last } = db().prepare('SELECT MAX(position) AS last FROM products').get() as { last: number | null }
  db()
    .prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)')
    .run(id, p.type, p.name, p.short, p.price, p.line, JSON.stringify(p.sizes), JSON.stringify(p.details), p.photos, p.hidden ? 1 : 0, (last ?? -1) + 1)
}

export function changeProduct(id: string, p: Draft) {
  db()
    .prepare('UPDATE products SET type = ?, name = ?, short = ?, price = ?, line = ?, sizes = ?, details = ?, photos = ?, hidden = ? WHERE id = ?')
    .run(p.type, p.name, p.short, p.price, p.line, JSON.stringify(p.sizes), JSON.stringify(p.details), p.photos, p.hidden ? 1 : 0, id)
}

export const hideProduct = (id: string, hidden: boolean) => void db().prepare('UPDATE products SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id)
export const deleteProduct = (id: string) => void db().prepare('DELETE FROM products WHERE id = ?').run(id)
export const deleteSamples = () => void db().prepare('DELETE FROM products WHERE photos = ?').run(SAMPLE)

/** Swaps a piece with the one above (-1) or below (1) it. */
export function moveProduct(id: string, by: -1 | 1) {
  const ids = rows().map((r) => r.id)
  const at = ids.indexOf(id)
  const to = at + by
  if (at < 0 || to < 0 || to >= ids.length) return
  ;[ids[at], ids[to]] = [ids[to], ids[at]]
  const set = db().prepare('UPDATE products SET position = ? WHERE id = ?')
  db().exec('BEGIN IMMEDIATE')
  ids.forEach((x, i) => set.run(i, x))
  db().exec('COMMIT')
}

/** What customers have written from the contact page, newest first. */
export const allMessages = () => db().prepare('SELECT * FROM messages ORDER BY id DESC').all() as unknown as (Message & { id: number; sent: number })[]
export const addMessage = (m: Message) => void db().prepare('INSERT INTO messages (sent, name, email, body) VALUES (?, ?, ?, ?)').run(Date.now(), m.name, m.email, m.body)
export const deleteMessage = (id: number) => void db().prepare('DELETE FROM messages WHERE id = ?').run(id)
export const messagesSince = (time: number) => (db().prepare('SELECT COUNT(*) AS n FROM messages WHERE sent > ?').get(time) as { n: number }).n

/** Photo folders some product is using. */
export const photosInUse = () => new Set(rows().map((r) => r.photos))

/** Lightweight readiness probe for /api/health. */
export const ping = () => Boolean(db().prepare('SELECT 1 AS ok').get())
