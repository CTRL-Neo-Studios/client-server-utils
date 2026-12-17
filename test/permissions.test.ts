import { expect, it, vi } from 'vitest'
import { definePermission } from '../src/runtime/shared/utils/shared/permissions/engine'
import {
	allOf, anyOf, auditPermission, checkPermission, custom, gate, not, prerequisite,
} from '../src/runtime/shared/utils/shared/permissions/runtime'
import type { Clause } from '../src/runtime/shared/types/shared/permissions'

async function evaluate(...check: Clause<unknown>[]) {
	const permission = definePermission({ id: 'edit', check })
	const fast = await checkPermission(permission, {})
	const { trace, ...audit } = await auditPermission(permission, {})
	expect(fast.trace).toBeUndefined()
	expect(audit).toEqual(fast)
	expect(trace?.granted).toBe(fast.granted)
	return { ...audit, trace }
}

const error = new Error('offline')
const broken = gate('service', async () => { throw error })
const allowed = gate('member', () => true)
const missing = prerequisite('setup', () => false, { message: 'Enable MFA' })

it('stops on errors before an alternative can grant, but audits the alternative', async () => {
	const alternative = vi.fn(() => true)
	const result = await evaluate(anyOf(broken, gate('alternative', alternative)))
	expect(alternative).toHaveBeenCalledTimes(1)
	expect(result).toMatchObject({ granted: false, outcome: 'error', error, failedAt: 'service' })
	expect(result.trace?.children?.[0]).toMatchObject({
		granted: false, error: true, children: [{ error: true, granted: false }, { granted: true }],
	})
})

it('records audit-only errors without changing successful nested decisions', async () => {
	const result = await evaluate(allOf(anyOf(allowed, broken), not(missing)))
	expect(result.outcome).toBe('granted')
	expect(result.trace?.children?.[0]).toMatchObject({ granted: true, children: [
		{ granted: true, children: [{ granted: true }, { error: true }] }, { granted: true },
	] })
})

it('reports the decisive leaf rather than earlier alternatives or later audit failures', async () => {
	const later = vi.fn(() => false)
	const result = await evaluate(anyOf(missing, allowed), allOf(gate('owner', () => false)), prerequisite('later', later), broken)
	expect(later).toHaveBeenCalledTimes(1)
	expect(result).toMatchObject({ outcome: 'denied', failedAt: 'owner', message: 'owner' })
})

it('reports the missing prerequisite when no alternative passes', async () => {
	expect(await evaluate(anyOf(gate('admin', () => false), allOf(missing)))).toMatchObject({
		outcome: 'prerequisite_missing', failedAt: 'setup', message: 'Enable MFA',
	})
})

it('attributes a failed negation to not, not to a failed alternative', async () => {
	expect(await evaluate(not(anyOf(missing, allowed)))).toMatchObject({ outcome: 'denied', failedAt: 'not' })
})

it('never negates custom errors without an Error object into grants', async () => {
	const external = custom('external', () => ({ granted: false, permissionId: 'external', outcome: 'error' }))
	expect(await evaluate(not(allOf(external)))).toMatchObject({
		granted: false, outcome: 'error', failedAt: 'external', trace: { error: true },
	})
})
