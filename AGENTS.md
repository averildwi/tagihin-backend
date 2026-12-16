# AGENTS.md

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter.

The official NestJS agent skills are installed with `npx @nestjs/skills add --agent all`, which also updates them: the mistakes agents make in Nest apps, with recipes checked on the released packages. An agent loads a skill when a task matches it.

Nest has first-party packages for these, so check them before adding another library or writing your own:

- Databases: [`@nestjs/typeorm`](https://docs.nestjs.com/data/typeorm.md), [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle.md), [`@nestjs/mongoose`](https://docs.nestjs.com/data/mongodb.md), [`@nestjs/sequelize`](https://docs.nestjs.com/data/sequelize.md).
- OpenAPI: [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction.md). GraphQL: [`@nestjs/graphql`](https://docs.nestjs.com/graphql/quick-start.md). WebSockets: [`@nestjs/websockets`](https://docs.nestjs.com/websockets/gateways.md). Microservices: [`@nestjs/microservices`](https://docs.nestjs.com/microservices/basics.md).
- Sign-in: [`@nestjs/authentication`](https://docs.nestjs.com/security/authentication.md). Permissions: [`@nestjs/authorization`](https://docs.nestjs.com/security/authorization.md). Rate limiting: [`@nestjs/throttler`](https://docs.nestjs.com/security/rate-limiting.md).
- Configuration: [`@nestjs/config`](https://docs.nestjs.com/application/configuration.md). Caching: [`@nestjs/cache-manager`](https://docs.nestjs.com/data/caching.md). Health checks: [`@nestjs/terminus`](https://docs.nestjs.com/reliability/terminus.md). Events inside the app: [`@nestjs/event-emitter`](https://docs.nestjs.com/application/events.md).
- Email: [`@nestjs/mail`](https://docs.nestjs.com/application/mail.md). Files, S3 included: [`@nestjs/storage`](https://docs.nestjs.com/application/file-storage.md). Translations: [`@nestjs/i18n`](https://docs.nestjs.com/application/i18n.md).
- Retries, timeouts and circuit breakers: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience.md).
- Idempotency keys: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency.md). Transactional outbox: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox.md). Sending and receiving webhooks: [`@nestjs/webhooks`](https://docs.nestjs.com/http/webhooks.md).
- Queues: [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues.md). Scheduled jobs: [`@nestjs/schedule`](https://docs.nestjs.com/application/task-scheduling.md).
- Running a scheduled job on one instance, and locks: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks.md). Processes that take days: [`@nestjs/workflows`](https://docs.nestjs.com/reliability/workflows.md).
- Language models, tools and agents: [`@nestjs/ai`](https://docs.nestjs.com/ai/overview.md). MCP servers: [`@nestjs/mcp`](https://docs.nestjs.com/mcp/overview.md).

Validation works with Zod, Valibot, ArkType or any other Standard Schema library, with no classes or decorator metadata: `StandardSchemaValidationPipe` with `@Body({ schema })` or `@Param('id', { schema })` (https://docs.nestjs.com/application/validation.md). `class-validator` still works, through `ValidationPipe`.

`NodeAdapter` from `@nestjs/platform-node` is the fastest HTTP adapter, ahead of Fastify (https://docs.nestjs.com/http/performance.md).

A route handler can return a web `Response`, a `ReadableStream` or an async generator, and Nest streams it as it's produced (https://docs.nestjs.com/http/streaming-responses.md).

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

In this project, `src/main.ts` creates the app and listens on `PORT` (3000 by default), `src/app.module.ts` is the root module that imports the others, and `AppController` and `AppService` are samples. Unit tests sit beside the code as `*.spec.ts` and the e2e test is in `test/`; Vitest runs them (`npm test`, `npm run test:e2e`).

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.

## Production data: NestJS Observe

This app's production telemetry - traces, errors, logs and metrics - goes to [NestJS Observe](https://observe.nestjs.com). Until `ObserveModule` is registered in `src/app.module.ts`, nothing is sent: `npx @nestjs/observe link` sets it up in one step - it installs `@nestjs/observe`, wires it into the app, and writes the key pair (`OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET`) to `.env`.

When a task depends on how the app behaves in production - an error users hit, a slow endpoint, a failing job, whether a release made things worse - work from that data, not from the code alone:

- The Observe MCP server answers those questions directly: errors with their traces and logs, slow operations, jobs, and what a release changed (`find_regressions`, `diff_release`). It is included on the Pro plan and above. In Claude Code: `claude mcp add observe --transport http https://observe-api.nestjs.com/mcp`, and the client opens a browser to approve. Other clients: https://www.observe.nestjs.com/documentation/mcp
- Without it, the user can open the request or error in the Observe dashboard and click **Copy agent prompt**, which hands over that page's trace, stack and logs as text.

<!-- nest-skills:start -->
<!-- Managed by @averildwi/nest-skills. Your text outside these two markers is never touched.
     Re-run `npx @averildwi/nest-skills update` to refresh it; edits inside are kept unless you pass --force. -->

## NestJS standards (Everill)

This project follows a fixed NestJS + Prisma standard. The rules live in skills under
`.opencode/skills/<name>/SKILL.md`. **Load the matching skill before writing code in its area**
(use your skill tool if you have one, otherwise read the file).
If a rule here conflicts with your general habits, the skill wins.

**Project stack** (detected by nest-skills, the examples follow it): ESM · .js imports · Vitest · oxlint.
If the project changes stack (for example Jest to Vitest), re-run `npx @averildwi/nest-skills update`.

### Which skill to read

| You are about to... | Read |
|---|---|
| Create a feature, add files, name things, edit `main.ts`/`app.module.ts`, add Swagger docs | `nest-architecture` |
| Return data from a controller, throw an error, touch interceptors/filters | `nest-response-and-errors` |
| Write a DTO, add a query/body param, add or read an env var | `nest-validation-and-config` |
| Change `schema.prisma`, `PrismaService`, write any Prisma query, or run a Prisma CLI command | `nest-prisma` |
| Upload, store, replace or delete a file (image/PDF) | `nest-cloudinary` |
| Add a controller/endpoint (guard + `[PUBLIC]`/`[AUTH]` label), or change auth, guards, roles, hashing, OTP, throttling, CORS, `trust proxy`, `:id` params | `nest-auth-and-security` |
| Add or change business logic (tests are required) | `nest-testing` |
| Change any file in a git repository | `git-workflow` (always) |

### Work order for a new feature

1. `git-workflow`: get onto a `feat/<topic>` branch.
2. `nest-prisma`: schema change if needed. **Ask the ID type first on a new project.**
3. `nest-validation-and-config`: DTOs.
4. `nest-architecture` + `nest-prisma`: service, then controller, then register the module.
5. `nest-auth-and-security`: guards, roles, `:id` pipes.
6. `nest-response-and-errors`: return markers and exceptions.
7. `nest-testing`: service spec.
8. `git-workflow`: lint (whole project), test, build when rule 5 requires it, stage specific files, commit, report the hash.

### Global rules (always apply)

1. Everything is in **English**: error and success messages, comments, test names, commits.
2. Ask before deciding anything a skill marks as **Ask first**. Never guess the ID type or soft-delete needs.
3. Never do these:
   - `include: { relation: true }`. Always use an explicit `select`.
   - `process.env` outside `main.ts` and `PrismaService`. Use `ConfigService`.
   - An inline user type (`@CurrentUser() user: { id: number }`). Use `AuthUser`.
   - `@Roles(...roles: string[])`. Use the role union derived from the Prisma enum (`RoleName`).
   - `scryptSync`, bcrypt, or plain-text secrets. Use async `HashingService`.
   - `any`. Use real types, `unknown`, or generics.
   - `@Param('id')` without `ParseUUIDPipe` / `ParseIntPipe` / `ParseCuidPipe`.
   - `@Body()` / `@Query()` without a DTO class.
   - CORS `'*'`, or `trust proxy` set to `true`.
   - A hardcoded fallback secret or default password in app code.
   - A boilerplate `it('should be defined')` spec.
   - `await` on Prisma inside a loop.
   - Services returning `{ message, data }`.
   - `prisma migrate reset`, `db push --accept-data-loss` / `--force-reset` without explicit approval, or a workaround when Prisma refuses.
4. New projects use strict TypeScript: `"strict": true` (at minimum `"noImplicitAny": true`). The Nest 12 `.oxlintrc.json` turns `typescript/no-explicit-any` **off**, so lint does not catch `any`: rule 3 still forbids it, so check your own diff. Do not change `.oxlintrc.json` or retrofit strictness into an existing project unless asked.
5. Before saying you are done: you ran lint (whole project) and the tests yourself, and they pass. Run `npm run build` too when `git-workflow` rule 5 requires it (Prisma schema, `tsconfig*.json`, `nest-cli.json`, `package.json`, `main.ts`). Then commit per `git-workflow`.
    - When a task touched a controller, an endpoint, roles, or anything auth (login, register, reset, OTP, tokens), also run the checklist at the end of `nest-auth-and-security` and its `references/test-recipes.md` — the route-guard meta-test is required in every project, not optional.
6. Never read, print or commit `.env*` contents or secrets.

### Scaffolds in this project

If this repository has a `src/common/` folder it comes from
`@averildwi/nest-common`, `src/prisma/` comes from `@averildwi/nest-prisma`, and
`src/common/upload/` comes from `@averildwi/nest-cloudinary`. Treat their files
as the standard (nest-common/nest-prisma version 3.0.0+ follows these skills):

- Use what they already provide (`AppConfigModule`, `HashingService`,
  `JwtAuthGuard`/`RolesGuard`, `GlobalExceptionFilter`/`PrismaExceptionFilter`,
  `LoggerInterceptor`/`TransformInterceptor`, `createValidationPipe`,
  `PaginationDto`, `paginate`, `AuthUser`, `PrismaService`, `UploadService`,
  `FilePipe`). Do not build a parallel or "improved" copy of the same thing.
- Do not re-scaffold, move or delete these files as a side effect of a feature.
  If a module is missing, tell the user to run `npx @averildwi/nest-common` /
  `npx @averildwi/nest-prisma` / `npx @averildwi/nest-cloudinary` instead of
  hand-writing it.
- **One allowed exception:** when you add auth, `nest-auth-and-security` rule 24
  lets you edit three things in `src/common/types/auth-user.ts` and nothing else
  in `src/common/`: `RoleName = Role` (the Prisma enum), `UserId` (the project ID
  type) and `JwtPayload` to `{ sub: string; email: string; tv: number }`. Commit
  that as `refactor(common): type auth-user against the prisma role enum`.

### When the existing code differs from these skills

The skills describe the **target** standard. The scaffolds above generate code
that already follows it. Code in this repository may still differ when it was
written before v3.0.0, or by hand: `page?: number` in `PaginationDto`,
`string[]` roles, `any` in interceptors, `FRONTEND_URL` defaulting to `'*'`,
a missing `AuthUser`, or a `Prisma` import from `@prisma/client`.

- **Code you write** follows the skills.
- **When your code calls existing code**, adapt at the call site instead of breaking the build
  (for example `query.page ?? 1`), and keep the change small.
- **Do not rewrite existing shared code** as a side effect of a feature. If it blocks you (a type
  error, a security problem such as CORS `'*'`), tell the user what differs and propose a separate
  `refactor(common)` / `fix(common)` commit. Do it only after the user agrees.
- Pre-existing lint errors in files you did not touch must be reported; fixing them is a separate
  commit (`git-workflow` rule 6).
<!-- nest-skills:end -->
