import Joi from 'joi';

export const projectEnvSchema = Joi.object({
  PUBLIC_APP_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
});
