-- K-12 (ADR-0105): wersja jednostki Core ostatnio zastosowana do zespołu. Zdarzenia
-- `organization.unit.*` z kanału Core zmieniają nazwę i archiwizację zespołu tylko wtedy, gdy mają
-- wyższą wersję, więc spóźnione starsze zdarzenie nie cofnie nowszej nazwy.
ALTER TABLE "public"."teams" ADD COLUMN "core_version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "public"."teams" ADD CONSTRAINT "teams_core_version_check" CHECK ("core_version" >= 0);
