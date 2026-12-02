const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

let resendResult;
const originalLoad = Module._load;
Module._load = function mockLoad(request, parent, isMain) {
  if (parent?.filename?.endsWith("auth.controller.js") && request === "../services/auth.service") {
    return { resendVerificationEmail: async () => (typeof resendResult === "function" ? resendResult() : resendResult) };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { resendVerification } = require("../src/controller/auth.controller");
Module._load = originalLoad;

const call = async () => {
  const res = { statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  const originalError = console.error;
  console.error = () => {};
  try { await resendVerification({ user: { uid: "u1" } }, res); } finally { console.error = originalError; }
  return res;
};

test("missing email provider configuration returns a coded, user-safe failure", async () => {
  resendResult = { sent: false, reason: "EMAIL_PROVIDER_NOT_CONFIGURED" };
  const res = await call();
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.errors.code, "EMAIL_PROVIDER_NOT_CONFIGURED");
  assert.doesNotMatch(res.body.message, /not configured|administrator/i);
  assert.equal(res.body.message, "We couldn't send your verification email. Please try again later or contact MENRO support.");
});

test("an email provider rejection is reported as a delivery failure, never as success", async () => {
  resendResult = () => { const e = new Error("rejected"); e.code = "EMAIL_DELIVERY_FAILED"; throw e; };
  const res = await call();
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.success, false);
  assert.equal(res.body.errors.code, "EMAIL_DELIVERY_FAILED");
});

test("a delivered verification email is reported as sent", async () => {
  resendResult = { sent: true, provider: "resend", messageId: "m1" };
  const res = await call();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data, { sent: true });
});

test("an already verified account is reported without sending", async () => {
  resendResult = { sent: false, alreadyVerified: true };
  const res = await call();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.alreadyVerified, true);
});
