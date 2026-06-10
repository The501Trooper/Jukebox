# Multi-path media dedup — TODO

Single `media` row per logical song; multiple `media_files` rows (one per
physical path/media root). Dedup match key: `(artist_id, album_id, title,
track_number)`. Playback picks the first non-missing `media_files` row
ordered by `media_root_id`.

See plan: `C:\Users\<user>\.claude\plans\some-libraries-may-have-peppy-boole.md`

## Backend

- [x] `db/models.py`: add `MediaFile` model + `media_files` table; remove
  `Media.file_path` / `Media.media_root_id`; add `Media.files` relationship;
  keep `Media.is_missing` as denormalized cache; update `MediaRoot`
  relationship
- [x] Alembic migration: create `media_files`, backfill from existing
  `media` rows, drop `media.file_path` / `media.media_root_id`
- [x] `services/scanner.py`: rework `_process_audio` / `_process_video` to
  return metadata only; rework `scan_root` to look up by `MediaFile`,
  dedupe-match new paths against existing `Media` rows, create
  `MediaFile` rows, recompute `Media.is_missing`
- [x] `main.py`: add/use `get_active_file_path()` helper for playback;
  replace `media.file_path` usages; handle no-active-path edge case
- [x] `api/library.py`: remove `file_path` from `MediaResponse`

## Tests

- [x] Update `tests/conftest.py` and `tests/test_scanner.py` fixtures for
  `media_files`
- [x] New scanner test: second-root match merges into existing `Media` via
  new `MediaFile`
- [x] New scanner test: `Media.is_missing` only true when all `MediaFile`
  rows missing, recovers when one reappears
- [x] New test: `get_active_file_path` picks lowest `media_root_id`
  non-missing path

## Docs

- [x] `docs/architecture.md`: document `media_files` table + dedupe rule
- [x] `docs/api-reference.md`: remove `file_path` from `MediaResponse`
  (field was never documented in api-reference.md — nothing to remove)

## Verification

- [x] `pytest` passes in `backend/` (54 passed)
- [x] Manual: two roots with the same tagged song -> one `media` row, two
  `media_files` rows
- [x] Manual: remove one file, rescan -> still plays from remaining root,
  `is_missing` stays false
- [x] Manual: remove both files, rescan -> `is_missing` true, queue skips it
