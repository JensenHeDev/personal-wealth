[简体中文](CONTRIBUTING.md) | **English** · [Home](README.en.md)

# Contributing

1. Locate the change in the [architecture](docs/en/architecture.md). Reproduce it with fictitious data and describe expected and actual behavior. Report security issues privately using the [security guide](SECURITY.en.md).
2. Work on a separate branch. Keep money in integer cents and branch on stable business types. Supply English and Simplified Chinese for new labels and validation messages. Preserve user text. Link each new document to the same topic in the other language.
3. Follow [development checks](docs/en/development.md). Compare calculations across languages on one fixture, test denial paths for permission changes and update the offline digest for changed assets.
4. Review `git diff --cached --name-only` and `git diff --cached --check`. Exclude local configuration, databases, exports, build output and logs. In the pull request, describe behavior, compatibility, test results and untested environments. Use only synthetic data in screenshots.
