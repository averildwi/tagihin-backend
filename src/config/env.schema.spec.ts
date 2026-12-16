import Joi from 'joi';
import { baseEnvSchema } from '../common/config/base-env.schema.js';
import { projectEnvSchema } from './env.schema.js';

const envSchema = baseEnvSchema.concat(projectEnvSchema);

const validEnv = {
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/tagihin',
  JWT_SECRET: 'a'.repeat(32),
  PUBLIC_APP_URL: 'http://localhost:3000',
  XENDIT_TEST_API_KEY: 'xnd_test_key',
  XENDIT_TEST_CALLBACK_TOKEN: 'callback-token',
  XENDIT_TEST_BUSINESS_ID: 'demo-business',
  LLM_API_KEY: 'llm-key',
  LLM_MODEL: 'demo-model',
  RESEND_API_KEY: 'resend-key',
  MAIL_FROM: 'Tagihin <billing@example.test>',
};

describe('env schema', () => {
  it('accepts a complete local configuration and applies safe defaults', () => {
    const { error, value } = envSchema.validate(validEnv, {
      abortEarly: false,
    });

    expect(error).toBeUndefined();
    expect(value.PORT).toBe(3000);
    expect(value.FRONTEND_URL).toBe('');
    expect(value.TRUST_PROXY_HOPS).toBe(0);
    expect(value.JWT_EXPIRES_IN).toBe('7d');
  });

  it('rejects a configuration without a JWT secret', () => {
    const { JWT_SECRET: _secret, ...envWithoutSecret } = validEnv;
    const { error } = envSchema.validate(envWithoutSecret, {
      abortEarly: false,
    });

    expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
      'JWT_SECRET',
    );
  });

  it('rejects a JWT secret shorter than 32 characters', () => {
    const { error } = envSchema.validate(
      { ...validEnv, JWT_SECRET: 'too-short' },
      { abortEarly: false },
    );

    expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
      'JWT_SECRET',
    );
  });

  it('rejects a configuration without a database URL', () => {
    const { DATABASE_URL: _url, ...envWithoutDatabase } = validEnv;
    const { error } = envSchema.validate(envWithoutDatabase, {
      abortEarly: false,
    });

    expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
      'DATABASE_URL',
    );
  });

  it('rejects a missing public app URL', () => {
    const { PUBLIC_APP_URL: _url, ...envWithoutPublicUrl } = validEnv;
    const { error } = envSchema.validate(envWithoutPublicUrl, {
      abortEarly: false,
    });

    expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
      'PUBLIC_APP_URL',
    );
  });

  it('rejects a public app URL with an unsupported scheme', () => {
    const { error } = projectEnvSchema.validate(
      { PUBLIC_APP_URL: 'ftp://tagihin.test' },
      { abortEarly: false },
    );

    expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
      'PUBLIC_APP_URL',
    );
  });

  it('rejects an empty public app URL', () => {
    const { error } = projectEnvSchema.validate({ PUBLIC_APP_URL: '' });

    expect(error).toBeInstanceOf(Joi.ValidationError);
  });

  it.each([
    'XENDIT_TEST_API_KEY',
    'XENDIT_TEST_CALLBACK_TOKEN',
    'XENDIT_TEST_BUSINESS_ID',
    'LLM_API_KEY',
    'LLM_MODEL',
    'RESEND_API_KEY',
    'MAIL_FROM',
  ])('rejects a configuration without %s', (key) => {
    const env: Record<string, string> = { ...validEnv };
    delete env[key];
    const { error } = envSchema.validate(env, { abortEarly: false });

    expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
      key,
    );
  });
});
