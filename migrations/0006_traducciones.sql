-- Migración 0006: traducciones de contenido de fichas (i18n ES/EN)
-- Problema (2026-12-11): el conmutador de idioma solo traducía etiquetas de
-- interfaz; el contenido de las fichas (descripcion, servicios, ...) nunca
-- cambiaba porque no existía capa de traducción.
--
-- Solución: columna `traducciones` (JSON) en las tablas de espejo público:
--   { "<lang_destino>": { "descripcion": str, "servicios": [str],
--     "funcionalidades": [str], "pais": str, "equipo_cargos": [str|null], ... } }
-- El origen de verdad sigue siendo app_documents.data.traducciones (mismo JSON);
-- el script scripts/translate-fichas.py (subcomando apply) escribe ambos y puede
-- re-proyectar con `resync`. La traducción cubre el idioma contrario al de la
-- ficha (lang='es' -> traducciones.en, lang='en' -> traducciones.es).
--
-- Los triggers de app_documents NO se tocan: su ON CONFLICT DO UPDATE solo
-- re-proyecta las columnas originales y preserva `traducciones` (no listada).

ALTER TABLE consultores ADD COLUMN traducciones TEXT;
ALTER TABLE software ADD COLUMN traducciones TEXT;
