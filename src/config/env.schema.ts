import Joi from 'joi';

export const projectEnvSchema = Joi.object({
  PUBLIC_APP_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  // Test-mode Xendit credentials only; there is no live-mode toggle.
  XENDIT_TEST_API_KEY: Joi.string().min(1).required(),
  XENDIT_TEST_CALLBACK_TOKEN: Joi.string().min(1).required(),
  XENDIT_TEST_BUSINESS_ID: Joi.string().min(1).required(),
  LLM_API_KEY: Joi.string().min(1).required(),
  LLM_MODEL: Joi.string().trim().min(1).required(),
  RESEND_API_KEY: Joi.string().min(1).required(),
  MAIL_FROM: Joi.string().trim().min(1).required(),
});
