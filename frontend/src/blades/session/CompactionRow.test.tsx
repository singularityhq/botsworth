// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CompactionRowView } from './CompactionRow'
import { compactionRow } from './testRows'
import { listColumns, type CompactionEntry } from './turnList.logic'

afterEach(cleanup)

const entry = (row = compactionRow(1_500_000)): CompactionEntry => ({ type: 'compaction', key: row.id, row })

/** The explorer-width column set (the 400 px rail form never shows compaction rows). */
const columns = listColumns(900)

describe('T1161 CompactionRowView (C2, QRY-30a)', () => {
  it('words the trigger, the way and the context, with the ≈ estimate in the muted tool style', () => {
    render(
      <CompactionRowView
        entry={entry()}
        prevStartMs={null}
        maxCost={2}
        tz="UTC"
        singleDay
        columns={{ ids: columns.ids, template: columns.template }}
      />,
    )
    expect(screen.getByText('Compaction (manual)')).toBeTruthy()
    expect(screen.getByText('plugin reload, no model call')).toBeTruthy()
    expect(screen.getByText('context 224k → 2k')).toBeTruthy()
    expect(screen.getByText('≈$0')).toBeTruthy()
  })

  it('words a summary compaction and its estimate', () => {
    render(
      <CompactionRowView
        entry={entry(compactionRow(1_500_000, { way: 'summary', trigger: 'auto', cost_est_usd: 0.084671 }))}
        prevStartMs={null}
        maxCost={2}
        tz="UTC"
        singleDay
        columns={{ ids: columns.ids, template: columns.template }}
      />,
    )
    expect(screen.getByText('Compaction (auto)')).toBeTruthy()
    expect(screen.getByText('model summary')).toBeTruthy()
    expect(screen.getByText('≈$0.085')).toBeTruthy()
  })
})
