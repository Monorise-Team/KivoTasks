-- Projekty i miesięczny czas na projektach dla HiraHR i FynraFinance (K-19, ADR-0128).
--
-- KivoTasks wysyła tylko zmiany, a porównuje je z ostatnim zdarzeniem w "outbox_events". Aplikacja włączona w firmie
-- później niż KivoTasks nie dostaje z kanału Core starszych zdarzeń, więc po nadaniu do niej dostępu wszystko, co
-- wysłano przed tą chwilą, idzie jeszcze raz. Tabela nadal nie ma danych firmy, tylko identyfikator i daty.
ALTER TABLE "public"."team_organizations"
  ADD COLUMN "hirahr_resend_before" TIMESTAMPTZ(3),
  ADD COLUMN "fynrafinance_resend_before" TIMESTAMPTZ(3);
