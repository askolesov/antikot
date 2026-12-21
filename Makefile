export KUBECONFIG ?= $(HOME)/.kube/sidequest.yaml
# Records (clips, log, config) never go to git; their home is this NAS folder.
BACKUP ?= /Volumes/shalteor/@Curated/@Projects/2026/2026-12-antikot/records

.PHONY: run deploy backup

run: ## local run, self-signed https on :8443
	python3 server.py

deploy: ## apply the manifests (image tag pinned in deploy/k8s/kustomization.yaml)
	kubectl apply -k deploy/k8s
	kubectl -n antikot rollout status deploy/antikot

backup: ## copy the records from the cluster to the NAS (adds and updates, never deletes there)
	test -d "$(BACKUP)"
	kubectl -n antikot exec deploy/antikot -- tar -C /app/data -cf - . | tar -C "$(BACKUP)" -xf -
