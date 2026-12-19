# Reference chart cases

## Origin

`chart-cases.json` and `python-number-cases.json` record what the Python reference gives for
small inputs that pin its edge cases. They were produced against the `aacc` repository, branch
`dev`, at commit 6b93724, with python-pptx 1.0.2, by a generator script kept outside this
repository.

- `chart-cases.json`: a list of cases. Each has a short plain `name`, the whole chart part as a
  string in `chart_xml`, and `reference`. That is either `{ "digest": { ... } }`, the reference
  decomposer's `native_chart` exactly as its JSON output carries it (inf and nan are already
  `null`), or `{ "raises": "<Python exception name>" }`, where the reference fails the whole
  deck.
- `python-number-cases.json`: for each string in `text`, what Python's `float()` and `int()`
  give: a number, `"inf"`, `"-inf"` or `"nan"` for a float that is not finite, or `"raises"`.

Cases where this code differs from the reference on purpose are left out. They are listed under
"Known differences from the reference" in `../decks/README.md`.

Never edit these files by hand. Regenerate them, and commit both files together.
