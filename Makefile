.PHONY: security test build dev

security:
	npm run security

test:
	npm test

build:
	npm run build:client

dev:
	npm run dev
