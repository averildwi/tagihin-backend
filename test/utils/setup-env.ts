// E2E tests use fake provider transports; boot still requires non-empty test
// credentials in the project schema. Real deployments must set real test keys.
const defaults: Record<string, string> = {
  XENDIT_TEST_API_KEY: 'xnd_test_e2e_key',
  XENDIT_TEST_CALLBACK_TOKEN: 'e2e-xendit-callback-token',
  XENDIT_TEST_BUSINESS_ID: 'demo-business',
  LLM_API_KEY: 'e2e-llm-api-key',
  LLM_MODEL: 'e2e-llm-model',
  RESEND_API_KEY: 'e2e-resend-key',
  MAIL_FROM: 'Tagihin <billing@example.test>',
};

for (const [key, value] of Object.entries(defaults)) {
  if (!process.env[key]) process.env[key] = value;
}
