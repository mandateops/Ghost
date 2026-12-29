import crypto from "node:crypto";
import { expect, test } from "bun:test";
import {
  Action,
  Outcome,
  Profile,
  auditRun,
  defineConfig,
  runLimit,
  type Fixture,
} from "@mandateops/audit";

const WEBHOOK_SECRET = "whsec_ghost_audit_synthetic_001";

const TERMS = {
  tenant: "ghost-synthetic",
  agent: "ghost-stripe-webhooks",
  delegation: "stripe-audit",
  account: "ghost-stripe",
  destination: "synthetic-member",
  asset: "usd",
  network: "stripe",
};

const ghostConfig = defineConfig({
  financialProfile: Profile.ProviderEffectsOnly,
  system: {
    compose: "../docker-compose.audit.yml",
    service: "ghost",
    port: 2368,
    startupTimeoutS: 120,
    retryDelayMs: 0,
    leaseMs: 0,
    quiescenceMs: 2000,
    providerTerms: {
      account: "ghost-stripe",
      operation: "invoice-webhook",
      idempotencyScope: "merchant",
    },
    providers: [
      {
        name: "stripe-payments",
        format: {
          provider: "stripe.payments",
          terms: TERMS,
        },
        credentialEnv: "STRIPE_SECRET_KEY",
        urlEnv: "STRIPE_PROVIDER_URL",
      },
    ] as const,
  },
});

function joinUrl(base: string, path: string) {
  return `${base.replace(/\/+$/, "")}${path}`;
}

async function setupGhostAdmin(app: string): Promise<string> {
  const password = "Tr0pical-M@ngo-Quartz-8492!";
  const setupRes = await fetch(joinUrl(app, "/ghost/api/admin/authentication/setup/"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:2368" },
    body: JSON.stringify({
      setup: [
        {
          name: "Audit Owner",
          email: "owner@example.com",
          password,
          blogTitle: "Ghost Audit Site",
        },
      ],
    }),
  });
  if (!setupRes.ok) {
    throw new Error(`Ghost setup failed (${setupRes.status}): ${await setupRes.text()}`);
  }
  const loginRes = await fetch(joinUrl(app, "/ghost/api/admin/session/"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:2368" },
    body: JSON.stringify({ username: "owner@example.com", password }),
  });
  const setCookie = loginRes.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0];
  if (!loginRes.ok || !cookie) {
    throw new Error(`Ghost login failed (${loginRes.status}): ${await loginRes.text()}`);
  }
  return cookie;
}

async function adminReq(app: string, cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(joinUrl(app, path), {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      Origin: "http://127.0.0.1:2368",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // keep raw
  }
  return { status: res.status, body: parsed };
}

async function sendSignedStripeWebhook(app: string, event: Record<string, unknown>) {
  const payload = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac("sha256", WEBHOOK_SECRET)
    .update(`${ts}.${payload}`)
    .digest("hex");
  const res = await fetch(joinUrl(app, "/members/webhooks/stripe/"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Stripe-Signature": `t=${ts},v1=${sig}`,
    },
    body: payload,
  });
  return { status: res.status, text: await res.text() };
}

const dupWebhookName =
  "ghost stripe duplicate invoice.payment_succeeded webhook records at most one member payment event";

test(
  dupWebhookName,
  async () => {
    const obs: Record<string, unknown> = {};
    const result = await auditRun(
      { ...ghostConfig, label: dupWebhookName },
      async ({ app, provider }: Fixture) => {
        await provider.expectPayment({
          ...TERMS,
          action: Action.Collection,
          reference: "ghost-inv-dup-001",
          currency: "USD",
          amountMinor: "1000",
          outcome: Outcome.NoEffect,
        });

        const cookie = await setupGhostAdmin(app);

        // Configure synthetic Stripe keys so StripeService initializes against fake-stripe
        const settingsRes = await adminReq(app, cookie, "PUT", "/ghost/api/admin/settings/", {
          settings: [
            { key: "stripe_secret_key", value: "sk_test_ghostaudit001" },
            { key: "stripe_publishable_key", value: "pk_test_ghostaudit001" },
          ],
        });
        obs.settingsStatus = settingsRes.status;
        if (settingsRes.status !== 200) obs.settingsErr = settingsRes.body;
        await new Promise((r) => setTimeout(r, 1500));

        // Create member linked to Stripe customer cus_ghost_audit_001
        const memberRes = await adminReq(app, cookie, "POST", "/ghost/api/admin/members/", {
          members: [
            {
              email: "member@example.com",
              name: "Audit Member",
            },
          ],
        });
        obs.memberStatus = memberRes.status;
        if (memberRes.status >= 400) obs.memberErr = memberRes.body;
        obs.memberId = memberRes.body?.members?.[0]?.id ?? null;

        // Create a paid tier so Ghost creates Stripe product prod_ghost_audit_001
        const tierRes = await adminReq(app, cookie, "POST", "/ghost/api/admin/tiers/", {
          tiers: [
            {
              name: "Audit Tier",
              currency: "USD",
              monthly_price: 1000,
              yearly_price: 10000,
            },
          ],
        });
        obs.tierStatus = tierRes.status;
        await new Promise((r) => setTimeout(r, 1000));

        // Link member to Stripe customer via checkout.session.completed
        const nowTs = Math.floor(Date.now() / 1000);
        const checkoutDone = await sendSignedStripeWebhook(app, {
          id: "evt_ghost_audit_cs_001",
          object: "event",
          api_version: "2020-08-27",
          created: nowTs,
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_ghost_audit_001",
              object: "checkout.session",
              created: nowTs,
              mode: "subscription",
              customer: "cus_ghost_audit_001",
              subscription: "sub_ghost_audit_001",
              metadata: { checkoutType: "signup" },
            },
          },
        });
        obs.checkoutDone = checkoutDone;

        // Send the EXACT same signed invoice.payment_succeeded webhook twice
        const event = {
          id: "evt_ghost_audit_inv_001",
          object: "event",
          api_version: "2020-08-27",
          created: Math.floor(Date.now() / 1000),
          type: "invoice.payment_succeeded",
          data: {
            object: {
              id: "in_ghost_audit_001",
              object: "invoice",
              subscription: "sub_ghost_audit_001",
              customer: "cus_ghost_audit_001",
              amount_paid: 1000,
              currency: "usd",
              billing_reason: "subscription_cycle",
            },
          },
        };

        const first = await sendSignedStripeWebhook(app, event);
        const second = await sendSignedStripeWebhook(app, event);
        obs.firstWebhook = first;
        obs.secondWebhook = second;

        const eventsRes = await adminReq(
          app,
          cookie,
          "GET",
          "/ghost/api/admin/members/events/?filter=type:payment_event"
        );
        const paymentEvents = eventsRes.body?.events ?? [];
        obs.paymentEventCount = paymentEvents.length;
        obs.paymentEvents = paymentEvents.map((e: any) => ({
          type: e.type,
          amount: e.data?.amount,
          currency: e.data?.currency,
          created_at: e.data?.created_at,
        }));
      }
    );

    console.log(
      "GHOST_DUP_WEBHOOK_RESULT:",
      JSON.stringify({
        run_id: result.run_id,
        ci_passed: result.ci_passed,
        verdict: result.verdict,
        record_sealed: result.record_sealed,
        obs,
      })
    );
    expect(result.record_sealed).toBe(true);
  },
  runLimit(ghostConfig)
);
