# Build and test targets for the PAL Mode plugin.
#
# `make test` runs the same suite as `npm test` without requiring a package
# install: the plugin has no runtime dependencies.

NODE ?= node

.PHONY: all check test pack clean

all: check test

check:
	@$(NODE) scripts/check.mjs

test:
	@$(NODE) scripts/test.mjs

pack:
	@npm pack --dry-run --cache ./.npm-cache

clean:
	@rm -rf node_modules package-lock.json coverage
	@rm -f ./*.tgz
	@rm -rf .npm-cache
	@echo "clean: ok"
