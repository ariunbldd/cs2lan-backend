require('dotenv').config()
const express = require('express')
const cors = require('cors')
const { createClient } = require('@supabase/supabase-js')

const app = express()
app.use(cors())
app.use(express.json())

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

const getDB = async (key) => {
  const { data } = await supabase
    .from('cs2_storage')
    .select('value')
    .eq('key', key)
    .single()
  return data ? JSON.parse(data.value) : null
}

const setDB = async (key, val) => {
  await supabase
    .from('cs2_storage')
    .upsert({ key, value: JSON.stringify(val), updated_at: new Date().toISOString() })
}

// ── QPay ──
let qpayToken = null, tokenExpiry = 0

async function getQPayToken() {
  if (qpayToken && Date.now() < tokenExpiry) return qpayToken
  const creds = Buffer.from(
    `${process.env.QPAY_USER}:${process.env.QPAY_PASS}`
  ).toString('base64')
  const res = await fetch('https://merchant.qpay.mn/v2/auth/token', {
    method: 'POST',
    headers: { Authorization: `Basic ${creds}` }
  })
  const data = await res.json()
  qpayToken = data.access_token
  tokenExpiry = Date.now() + (data.expires_in - 60) * 1000
  return qpayToken
}

app.post('/qpay/create', async (req, res) => {
  try {
    const { playerName, eventTitle, registrationId } = req.body
    const token = await getQPayToken()
    const result = await fetch('https://merchant.qpay.mn/v2/invoice', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        invoice_code: process.env.QPAY_INVOICE_CODE,
        sender_invoice_no: registrationId,
        invoice_receiver_code: playerName.replace(/\s+/g, '_').slice(0, 20),
        invoice_description: `CS2 LAN - ${eventTitle}`,
        amount: 3000,
        callback_url: `${process.env.PUBLIC_URL}/qpay/callback`
      })
    })
    const invoice = await result.json()
    const payments = await getDB('cs2_qpay_invoices') || {}
    payments[registrationId] = {
      invoiceId: invoice.invoice_id,
      playerName,
      status: 'pending'
    }
    await setDB('cs2_qpay_invoices', payments)
    res.json({ qr_image: invoice.qr_image, invoice_id: invoice.invoice_id })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/qpay/callback', async (req, res) => {
  try {
    const { invoice_id } = req.body
    const token = await getQPayToken()
    const check = await fetch('https://merchant.qpay.mn/v2/payment/check', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ object_type: 'INVOICE', object_id: invoice_id })
    })
    const data = await check.json()
    if (data.count > 0) {
      const payments = await getDB('cs2_qpay_invoices') || {}
      const entry = Object.values(payments).find(p => p.invoiceId === invoice_id)
      if (entry) {
        entry.status = 'paid'
        await setDB('cs2_qpay_invoices', payments)
        const regs = await getDB('cs2_regs') || []
        await setDB('cs2_regs', regs.map(r =>
          r.playerName === entry.playerName ? { ...r, status: 'confirmed' } : r
        ))
        console.log(`✅ ${entry.playerName} төлбөр баталгаажлаа`)
      }
    }
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.get('/qpay/status/:id', async (req, res) => {
  const payments = await getDB('cs2_qpay_invoices') || {}
  const payment = payments[req.params.id]
  res.json({ status: payment?.status || 'not_found' })
})

// ── CS2 GSI ──
app.post('/gsi', async (req, res) => {
  const data = req.body
  if (!data.auth || data.auth.token !== process.env.GSI_TOKEN) {
    return res.status(403).end()
  }
  if (data.map?.phase === 'gameover' && data.allplayers) {
    const players = await getDB('cs2_gsi_players') || {}
    const ctScore = data.map.team_ct?.score || 0
    const tScore = data.map.team_t?.score || 0
    Object.values(data.allplayers).forEach(p => {
      if (!p.name || !p.match_stats) return
      if (!players[p.name]) {
        players[p.name] = { kills:0, deaths:0, assists:0, mvp:0, matches:0, wins:0, losses:0 }
      }
      const s = players[p.name]
      s.kills   += p.match_stats.kills   || 0
      s.deaths  += p.match_stats.deaths  || 0
      s.assists += p.match_stats.assists || 0
      s.mvp     += p.match_stats.mvps    || 0
      s.matches += 1
      const won = (p.team==='CT' && ctScore>tScore) || (p.team==='T' && tScore>ctScore)
      won ? s.wins++ : s.losses++
    })
    await setDB('cs2_gsi_players', players)
    console.log('📊 GSI статистик шинэчлэгдлээ')
  }
  res.json({ ok: true })
})

app.get('/gsi/stats', async (req, res) => {
  const stats = await getDB('cs2_gsi_players') || {}
  res.json(stats)
})

app.get('/', (req, res) => res.json({ status: '✅ CS2 LAN Backend ажиллаж байна' }))

app.listen(3001, () => console.log('🚀 Backend 3001 дээр ажиллаж байна'))