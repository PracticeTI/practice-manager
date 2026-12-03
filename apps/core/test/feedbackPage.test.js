import test from 'node:test'
import assert from 'node:assert/strict'

import {
    DEFAULT_ADMIN_DASHBOARD_CARD_ORDER,
    normalizeAdminDashboardCardOrder,
} from '../src/lib/adminDashboardCardOrder.js'
import {
    FEEDBACK_PAGE_FEATURE_FLAG_KEY,
    getDefaultDomainFeatureFlags,
    isFeedbackPageFeatureEnabled,
    normalizeDomainFeatureFlags,
} from '../src/lib/domainFeatureFlags.js'

test('the Feedback page is on for every domain by default', () => {
    assert.equal(FEEDBACK_PAGE_FEATURE_FLAG_KEY, 'feedbackEnabled')
    for (const domainKey of ['default', 'acmeot', 'anything-else']) {
        assert.equal(getDefaultDomainFeatureFlags(domainKey).feedbackEnabled, true)
        assert.equal(isFeedbackPageFeatureEnabled({}, domainKey), true)
    }
})

test('a stored or submitted flag switches the Feedback page off', () => {
    assert.equal(normalizeDomainFeatureFlags({ feedbackEnabled: false }, 'acmeot').feedbackEnabled, false)
    assert.equal(normalizeDomainFeatureFlags({ feedbackEnabled: 'false' }, 'acmeot').feedbackEnabled, false)
    assert.equal(normalizeDomainFeatureFlags({ feedbackEnabled: 'true' }, 'acmeot').feedbackEnabled, true)
    assert.equal(isFeedbackPageFeatureEnabled({ feedbackEnabled: false }, 'acmeot'), false)
})

test('the Feedback card has a place in the dashboard order', () => {
    assert.ok(DEFAULT_ADMIN_DASHBOARD_CARD_ORDER.includes('feedback'))
    assert.ok(
        DEFAULT_ADMIN_DASHBOARD_CARD_ORDER.indexOf('feedback') > DEFAULT_ADMIN_DASHBOARD_CARD_ORDER.indexOf('tools'),
        'Feedback sits after Tools'
    )
    assert.ok(normalizeAdminDashboardCardOrder(['patients']).includes('feedback'))
})
