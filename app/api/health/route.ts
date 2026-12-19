import { NextResponse } from 'next/server'
import { ping } from '@/lib/store'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const dbOk = ping()
    if (!dbOk) {
      return NextResponse.json({ status: 'degraded', db: false }, { status: 503, headers: { 'cache-control': 'no-store' } })
    }
    return NextResponse.json(
      { status: 'ok', db: true, env: process.env.APP_ENV ?? process.env.NODE_ENV ?? 'production' },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  } catch (err) {
    console.error('Healthcheck failed', err)
    return NextResponse.json({ status: 'error', db: false }, { status: 503, headers: { 'cache-control': 'no-store' } })
  }
}
