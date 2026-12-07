-- Migration: Drop the PRO licensing table
-- Swaraloka has no PRO tier or licence checks; nothing reads this table.
-- The profile commands talked to the legacy Python backend, so there is no local profile table to drop.

DROP TABLE IF EXISTS licensing;
