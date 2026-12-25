import test from 'node:test';
import assert from 'node:assert/strict';
import { isMarketingCampaignEnabled } from '../marketing-campaign.js';

test('marketing campaigns run when no settings document is configured', () => {
    assert.equal(isMarketingCampaignEnabled(undefined), true);
    assert.equal(isMarketingCampaignEnabled({}), true);
});

test('marketing campaigns can be explicitly disabled', () => {
    assert.equal(isMarketingCampaignEnabled({ enabled: false }), false);
    assert.equal(isMarketingCampaignEnabled({ enabled: true }), true);
});
