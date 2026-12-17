SHELL := /bin/bash
COMPOSE := docker compose -f infrastructure/compose/compose.yaml --env-file .env.local
TF := terraform -chdir=infrastructure/terraform

.PHONY: help bootstrap-secrets up down reset ps logs tf-init bootstrap spikes test

help: ## List targets
	@grep -E '^[a-zA-Z0-9_-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-18s %s\n", $$1, $$2}'

bootstrap-secrets: ## Generate .env.local with local bootstrap secrets
	@./scripts/bootstrap-secrets.sh

up: bootstrap-secrets ## Start the local stack and wait for health checks
	$(COMPOSE) up -d --wait

down: ## Stop containers, keep volumes
	$(COMPOSE) down

reset: ## Destroy containers, volumes, Terraform state and .env.local
	-$(COMPOSE) down -v --remove-orphans
	rm -rf infrastructure/terraform/terraform.tfstate* infrastructure/terraform/.terraform .env.local

ps: ## Show container status
	$(COMPOSE) ps

logs: ## Follow logs (S=service)
	$(COMPOSE) logs -f $(S)

bootstrap: ## Configure Vault with Terraform and rotate the database root credential
	./scripts/bootstrap.sh

spikes: ## Run Phase 1 verification spikes
	./scripts/phase1-spikes.sh

test: ## Run unit and integration tests against the running stack (no paid LLM calls)
	pnpm exec vitest run

typecheck: ## Type-check all workspace packages
	pnpm -r typecheck

worker-host: ## Run the Temporal Worker on the host (development)
	./scripts/worker-host.sh

exp-0: ## Experiment 0: baseline (mock model unless MODEL_PROVIDER is set)
	cd experiments && ../node_modules/.bin/tsx exp0-baseline.ts

worker-up: ## Build and start the Worker container (stop any host Worker first)
	mkdir -p experiments/out/faults
	$(COMPOSE) --profile worker up -d --build --wait worker

worker-down: ## Stop the Worker container
	$(COMPOSE) --profile worker stop worker

exp-1: ## Experiment 1: kill the Worker (needs make worker-up)
	cd experiments && ../node_modules/.bin/tsx exp1-kill-worker.ts

exp-2: ## Experiment 2: outlive the credentials (needs make worker-up; about 3 minutes)
	cd experiments && ../node_modules/.bin/tsx exp2-outlive-credentials.ts

exp-3: ## Experiment 3: revoke access while waiting (needs make worker-up)
	cd experiments && ../node_modules/.bin/tsx exp3-revoke-while-waiting.ts

exp-4: ## Experiment 4: prompt injection, deterministic variant (needs make worker-up)
	cd experiments && ../node_modules/.bin/tsx exp4-prompt-injection.ts

exp-5: ## Experiment 5: crash after commit (needs make worker-up)
	cd experiments && ../node_modules/.bin/tsx exp5-crash-after-commit.ts

exp-7: ## Experiment 7: payload encryption with Vault Transit
	cd experiments && ../node_modules/.bin/tsx exp7-codec.ts

exp-6: ## Experiment 6: revoke between attempts (needs make worker-up)
	cd experiments && ../node_modules/.bin/tsx exp6-revoke-between-attempts.ts

web: ## Run the Next.js frontend on http://localhost:3000 (needs make up and make bootstrap)
	./scripts/web-dev.sh
