import { useState } from 'react'
import Sidebar from '../components/Sidebar'
import { useLanguage } from '../i18n/useLanguage'

// ========================================
// EMISSION FACTORS
// ========================================

const fields = [
  [
    'fuel',
    'Petrol used (litres)',
    2.348,
    'Combine errands into one trip.',
    'L', 'kg CO₂/L', 'US EPA',
    'https://www.epa.gov/greenvehicles/greenhouse-gas-emissions-typical-passenger-vehicle'
  ],
  [
    'power',
    'Grid electricity (kWh)',
    0.727,
    'Switch off equipment when idle.',
    'kWh', 'kg CO₂/kWh', 'India CEA, FY 2023–24',
    'https://www.cea.nic.in/api/dashboardReports/view-pdf/en/6a3f0681-1199-48f6-86b7-a6531d2fb8e1#page=28'
  ],
  [
    'rice',
    'Uncooked rice purchased (kg)',
    4.45,
    'Measure portions before cooking.',
    'kg', 'kg CO₂e/kg', 'Our World in Data',
    'https://ourworldindata.org/grapher/food-footprints?by_stage=combined&impact=carbon&unit=per_kg&view_type=specific_food_product'
  ],
  [
    'waste',
    'Non-meat food sent to landfill (kg)',
    0.551,
    'Plan meals around leftovers.',
    'kg', 'kg CO₂e/kg', 'US EPA WARM',
    'https://www.epa.gov/system/files/documents/2024-01/warm_management_practices_v16_dec.pdf#page=87'
  ]
]

// ========================================
// STYLING
// ========================================

const box = {
  background: 'white',
  border: '1px solid #dce7df',
  borderRadius: 18,
  padding: 20,
  minWidth: 0
}

const input = {
  width: '100%',
  padding: 11,
  marginTop: 5,
  borderRadius: 10,
  boxSizing: 'border-box',
  border: '1px solid #91ad9f',
  color: '#163c30'
}

// ========================================
// LOCAL STORAGE
// ========================================

const storageKey = month =>
  'zephyra.carbon.v1.' + month

function read(month) {
  try {
    const saved = JSON.parse(
      localStorage.getItem(storageKey(month))
    )

    return saved && typeof saved === 'object'
      ? saved
      : {}
  } catch {
    return {}
  }
}

// ========================================
// CARBON FOOTPRINT CALCULATION
// ========================================

function calculate(values, days) {
  const rows = []

  for (const [key, name, factor, tip, unit, factorUnit] of fields) {
    const raw = values[key]

    if (raw == null || raw === '') {
      continue
    }

    const n = Number(raw)

    if (
      !Number.isFinite(n) ||
      n < 0 ||
      n > 1000000
    ) {
      return null
    }

    rows.push({
      key,
      name,
      tip,
      quantity: n,
      unit,
      factor,
      factorUnit,
      kg: n * factor
    })
  }

  const total = rows.reduce(
    (sum, r) => sum + r.kg,
    0
  )

  rows.sort((a, b) => b.kg - a.kg)

  return {
    rows,
    total,
    daily: total / days
  }
}

// ========================================
// MAIN COMPONENT
// ========================================

export default function CarbonTracker() {
  const { language, t } = useLanguage()

  const [month, change] = useState(() => {
    const now = new Date()
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0')
  })

  const [values, set] = useState(
    () => read(month)
  )

  const [message, notify] = useState('')

  const [year, m] = month.split('-').map(Number)

  const lastDay = new Date(0)
  lastDay.setUTCFullYear(year, m, 0)
  const days = lastDay.getUTCDate()

  const result = calculate(values, days)

  const goal = Number(values.goal)

  const hasGoal = Number.isFinite(goal) && goal >= 0.01
  const validGoal = values.goal == null || values.goal === '' || hasGoal
  const canSave = result !== null && validGoal && (result.rows.length > 0 || hasGoal)

  const fmt = (n, maximumFractionDigits = 2) =>
    n.toLocaleString(language.locale, {
      maximumFractionDigits
    })

  // ========================================
  // HANDLE INPUT CHANGES
  // ========================================

  function update(key, value) {
    set(old => ({
      ...old,
      [key]: value
    }))

    notify('Unsaved changes')
  }

  // ========================================
  // SAVE MONTHLY DATA
  // ========================================

  function save(event) {
    event.preventDefault()

    if (!canSave) return

    try {
      localStorage.setItem(
        storageKey(month),
        JSON.stringify(values)
      )

      notify('Saved on this device')
    } catch {
      notify(
        'Storage unavailable. Changes were not saved.'
      )
    }
  }

  // ========================================
  // USER INTERFACE
  // ========================================

  return (
    <div className="app-layout">
      <Sidebar />

      <main
        id="main-content"
        tabIndex={-1}
        className="main-content"
        style={{
          color: '#163c30',
          background: '#f5f8f6',
          flex: 1,
          minWidth: 0,
          padding: 'clamp(16px,4vw,44px)'
        }}
      >

        {/* PAGE HEADER */}

        <h1
          style={{
            fontSize: 32,
            fontWeight: 750
          }}
        >
          {t('Carbon Tracker')}
        </h1>

        <p>
          {t(
            'Enter monthly quantities for one person or one household. Keep the same scope each month.'
          )}
        </p>

        <div
          style={{
            display: 'grid',
            gap: 18,
            marginTop: 20,
            alignItems: 'start',
            gridTemplateColumns:
              'repeat(auto-fit,minmax(min(310px,100%),1fr))'
          }}
        >

          {/* INPUT FORM */}

          <form
            onSubmit={save}
            style={{
              ...box,
              display: 'grid',
              gap: 15
            }}
          >

            {/* MONTH SELECTOR */}

            <label>
              {t('Month')}

              <input
                type="month"
                required
                style={input}
                value={month}
                onChange={e => {
                  const next = e.target.value

                  if (
                    !/^\d{4}-(0[1-9]|1[0-2])$/.test(next)
                  ) {
                    return
                  }

                  if (
                    message === 'Unsaved changes' &&
                    !window.confirm(
                      t('Discard unsaved changes?')
                    )
                  ) {
                    return
                  }

                  change(next)
                  set(read(next))
                  notify('')
                }}
              />
            </label>

            {/* EMISSION INPUTS */}

            {fields.map(([key, name, factor, , unit, factorUnit]) => (
              <div key={key}>
                <label htmlFor={'carbon-' + key}>{t(name)}</label>
                <small id={'carbon-factor-' + key} style={{ display: 'block', color: '#47665a' }}>
                  <bdi>{fmt(1)} {unit} ≈ {fmt(factor, 3)} {factorUnit.split('/')[0]}</bdi>
                </small>

                <input
                  id={'carbon-' + key}
                  aria-describedby={'carbon-factor-' + key}
                  type="number"
                  min="0"
                  max="1000000"
                  step="any"
                  style={input}
                  value={values[key] ?? ''}
                  onChange={e =>
                    update(key, e.target.value)
                  }
                />
              </div>
            ))}

            {/* CARBON REDUCTION TARGET */}

            <label>
              {t('Monthly target for tracked items')}
              {' '}(kg CO₂e)

              <input
                type="number"
                min="0.01"
                step="any"
                style={input}
                value={values.goal ?? ''}
                onChange={e =>
                  update('goal', e.target.value)
                }
              />
            </label>

            {/* SAVE BUTTON */}

            <button
              type="submit"
              disabled={!canSave}
              style={{
                background: '#145740',
                color: 'white',
                padding: 13,
                borderRadius: 10
              }}
            >
              {t('Save month')}
            </button>

            <small role="status">
              {message && t(message)}
            </small>
          </form>

          {/* RESULTS SECTION */}

          <section style={box}>

            {/* EMISSIONS SUMMARY */}

            <div
              style={{
                background: '#133f33',
                color: 'white',
                padding: 20,
                borderRadius: 14
              }}
            >
              <h2>
                {t('Estimated monthly emissions')}
              </h2>

              <strong style={{ fontSize: 32 }}>
                {result?.rows.length
                  ? fmt(result.total)
                  : '—'}
                {' '}kg CO₂e
              </strong>

              {!!result?.rows.length && (
                <p>
                  {t('Daily average')} ·{' '}
                  {fmt(result.daily)} kg CO₂e
                </p>
              )}
            </div>

            {/* INPUT VALIDATION */}

            {!result ? (
              <p>
                {t('Check your quantities.')}
              </p>
            ) : !result.rows.length ? (
              <p>
                {t('Enter a quantity to start.')}
              </p>
            ) : (
              <>
                <p style={{ marginBlock: 14 }}>
                  {t('Inputs included')} ·{' '}
                  {result.rows.length}/4
                </p>

                {/* EMISSIONS BREAKDOWN */}

                {result.rows.map(r => {
                  const share = result.total
                    ? (r.kg / result.total) * 100
                    : 0

                  return (
                    <details
                      key={r.key}
                      style={{
                        marginBottom: 16
                      }}
                    >
                      <summary style={{ cursor: 'pointer' }}>
                        {t(r.name)}{' · '}
                        <strong>{fmt(r.kg)} kg CO₂e · {fmt(share)}%</strong>
                      </summary>

                      {/* PROGRESS BAR */}

                      <div
                        style={{
                          height: 8,
                          background: '#e6eee9',
                          borderRadius: 8
                        }}
                      >
                        <div
                          style={{
                            height: 8,
                            width: share + '%',
                            background: '#217459',
                            borderRadius: 8
                          }}
                        />
                      </div>
                      <p><bdi>{fmt(r.quantity)} {r.unit} × {r.factor} {r.factorUnit}</bdi></p>
                    </details>
                  )
                })}

                {/* TARGET PROGRESS */}

                {hasGoal && (
                  <p>
                    {t('Target used')} ·{' '}
                    {fmt(
                      (100 * result.total) / goal
                    )}
                    %
                  </p>
                )}

                {/* PERSONALIZED RECOMMENDATION */}

                {result.total > 0 && (
                  <aside
                    style={{
                      background: '#e9f6ec',
                      padding: 14,
                      borderRadius: 12,
                      marginTop: 14
                    }}
                  >
                    <strong>
                      {t('Largest contributor')}
                      {' · '}
                      {t(result.rows[0].name)}
                    </strong>

                    <p>
                      {t(result.rows[0].tip)}
                    </p>
                  </aside>
                )}
              </>
            )}

            {/* CALCULATION METHODOLOGY */}

            <details style={{ marginTop: 18 }}>
              <summary>
                {t('How estimates work')}
              </summary>

              <p>
                {t(
                  'Blank inputs are excluded. Daily average divides the total by calendar days in the selected month.'
                )}
              </p>

              {fields.map(([key, name, factor, , , factorUnit, source, url]) => (
                <p key={key}>
                  {t(name)}{' · '}<bdi>{factor} {factorUnit}</bdi>{' · '}
                  <a href={url} style={{ textDecoration: 'underline' }}>{source}</a>
                </p>
              ))}
            </details>

          </section>

        </div>

      </main>
    </div>
  )
}
