-- Migración 0007: etiquetas de servicio (cross-cutting) en la tabla consultores
-- Problema (2026-12-17): el campo `tipo` es un único valor (empresa | consultor |
-- freelance | centro-tecnologico | formacion) y no admite que una ficha lleve
-- «Formación» además de su tipo principal. Micaot pidió etiquetar con «Formación»
-- (EN: Training) a las fichas que, aparte de su actividad principal, ofrecen
-- formación según su propia descripción/servicios.
--
-- Solución: columna `etiquetas` (JSON array de slugs de la taxonomía de
-- etiquetas; por ahora solo 'formacion') en el espejo público:
--   ["formacion"]
-- El origen de verdad sigue siendo app_documents.data.etiquetas (mismo JSON);
-- los writes SIEMPRE actualizan ambos lados (data + columna espejo), igual que
-- traducciones (migración 0006). Los triggers de app_documents NO se tocan: su
-- ON CONFLICT DO UPDATE no lista la columna — la preserva en UPDATE y la deja
-- NULL en INSERT.
--
-- El tipo primario 'formacion' (fichas cuya actividad ES formación/divulgación,
-- p. ej. ingenio-lean) vive en el campo `tipo`, no aquí.

ALTER TABLE consultores ADD COLUMN etiquetas TEXT;
