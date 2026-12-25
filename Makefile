.PHONY: release-major release-minor release-patch release

release-major: BUMP=major
release-minor: BUMP=minor
release-patch: BUMP=patch

release-major release-minor release-patch: release

release:
	@set -eu; \
	test -z "$$(git status --porcelain)" || { echo "Working tree is not clean"; exit 1; }; \
	git fetch origin --tags; \
	LATEST=$$(git tag --list 'v*' --sort=-version:refname | head -n 1); \
	LATEST=$${LATEST:-v0.0.0}; \
	VERSION=$${LATEST#v}; \
	MAJOR=$$(echo $$VERSION | cut -d. -f1); \
	MINOR=$$(echo $$VERSION | cut -d. -f2); \
	PATCH=$$(echo $$VERSION | cut -d. -f3); \
	case "$(BUMP)" in \
		major) MAJOR=$$((MAJOR + 1)); MINOR=0; PATCH=0 ;; \
		minor) MINOR=$$((MINOR + 1)); PATCH=0 ;; \
		patch) PATCH=$$((PATCH + 1)) ;; \
		*) echo "Invalid release type"; exit 1 ;; \
	esac; \
	NEW_VERSION="$$MAJOR.$$MINOR.$$PATCH"; \
	echo "Releasing $$LATEST -> v$$NEW_VERSION"; \
	bun -e 'const p = "app/src-tauri/tauri.conf.json"; const c = await Bun.file(p).json(); c.version = process.argv[1]; await Bun.write(p, JSON.stringify(c, null, 2) + "\n");' "$$NEW_VERSION"; \
	bun -e 'const p = "app/package.json"; const c = await Bun.file(p).json(); c.version = process.argv[1]; await Bun.write(p, JSON.stringify(c, null, 2) + "\n");' "$$NEW_VERSION"; \
	bun -e 'const p = "mobile/app.json"; const c = await Bun.file(p).json(); const [a, b, d] = process.argv[1].split(".").map(Number); c.expo.version = process.argv[1]; c.expo.android.versionCode = a * 10000 + b * 100 + d; await Bun.write(p, JSON.stringify(c, null, 2) + "\n");' "$$NEW_VERSION"; \
	git add app/src-tauri/tauri.conf.json app/package.json mobile/app.json; \
	git commit -m "release: v$$NEW_VERSION"; \
	git tag -a "v$$NEW_VERSION" -m "Release v$$NEW_VERSION"; \
	git push --atomic origin HEAD "v$$NEW_VERSION"; \
	echo "Successfully published tag v$$NEW_VERSION"
