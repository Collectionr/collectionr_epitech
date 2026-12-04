"""The instructions given to the vision-language model, with the picture of the card.

They are written in French and follow the prompt measured during the evaluation of
the model (Models/Qwen_OCR): the reference cards are French, and accuracy figures
only hold for the text they were measured with. Together they ask for the fields of
the contract (docs/AI/workflow/contrat-backend-worker-ocr.md §5.3), as printed.

The evaluation asked for everything at once, on the whole picture. The number of a
card is then a dozen pixels high, and it was read wrong on a card out of four. The
card is now looked at in several times (app/inference/qwen_engine.py):

- CARD_PROMPT, on the whole picture: the name, the language, and where the card is.
- SMALL_PRINT_PROMPT, on the bottom of the card, enlarged: its number and its set
  code.
- NAME_PROMPT, on the top of the card, enlarged and upright: the name again, for a
  card that lies on its side in the picture.

Two more differences with the prompt of the evaluation:

- None of the examples is a card of the reference set (tests/reference). The model
  copies an example when it cannot read the card: the set code and two of the
  numbers given as examples during the evaluation were the answers expected.
- The rarity is not asked for: its symbol is a few pixels wide, and the model makes
  one up (README, « Limites connues »).

Changing these texts changes what the worker answers: bump READING_REVISION
(app/inference/postprocessing.py), it is part of the `model_version` of a result.
"""

_COPY_THE_NAME = (
    "Copie EXACTEMENT le nom imprimé sur la carte, lettre par lettre. Ne "
    "corrige JAMAIS l'orthographe même si un mot te semble inhabituel (ex: "
    "'Pâtachiot', 'Taupikeau' sont des vrais noms)."
)

CARD_PROMPT = (
    "Cette image doit montrer UNE carte Pokémon. Extrais ces champs :\n"
    "- name : le nom de la carte, grand texte en haut de la carte (ex: "
    "Dracaufeu, Pikachu ex, Mewtwo VSTAR). PAS le nom d'une attaque (Grosse "
    "Morsure, Psyko, etc.).\n"
    '- language : la langue dans laquelle la carte est écrite, "fr" pour le '
    'français ou "en" pour l\'anglais.\n'
    "- bbox_2d : la boîte englobante de la carte entière dans l'image, "
    "[x1, y1, x2, y2].\n\n"
    "RÈGLES STRICTES — à respecter impérativement :\n"
    f"1. {_COPY_THE_NAME}\n"
    "2. N'INVENTE RIEN. Si tu ne lis pas clairement le nom, mets null.\n"
    '3. language vaut "fr" ou "en", sinon null.\n\n'
    "Si l'image ne montre aucune carte Pokémon, réponds uniquement :\n"
    '{"card": false}\n'
    "Sinon réponds UNIQUEMENT en JSON, sans texte autour, sans markdown :\n"
    '{"card": true, "name": "...", "language": "...", '
    '"bbox_2d": [x1, y1, x2, y2]}'
)

SMALL_PRINT_PROMPT = (
    "Cette image montre le bas d'une carte Pokémon, agrandi. Lis :\n"
    "- set_number : le numéro de collection de la carte, deux nombres séparés par "
    "un slash (ex: 045/198, 201/165, TG12/TG30, GG05/GG70). Garde les zéros et les "
    "lettres.\n"
    "- set_code : le code de l'extension imprimé juste avant ce numéro, avec son "
    "code de langue (ex: PAL FR, SVI EN). S'il n'y a qu'un symbole et pas de "
    "lettres, mets null.\n"
    "Copie exactement ce qui est imprimé. N'invente rien : si tu ne lis pas "
    "clairement un champ, mets null.\n"
    "Réponds uniquement en JSON, sans texte autour :\n"
    '{"set_code": "...", "set_number": "..."}'
)

NAME_PROMPT = (
    "Cette image montre le haut d'une carte Pokémon, agrandi. Extrais ce champ :\n"
    "- name : le nom de la carte, le plus grand texte (ex: Dracaufeu, Pikachu "
    "ex, Mewtwo VSTAR). PAS le nom du Pokémon dont elle est l'évolution, ni ses "
    "PV.\n"
    f"{_COPY_THE_NAME} N'invente rien : si tu ne lis pas clairement le nom, mets "
    "null.\n"
    "Réponds UNIQUEMENT en JSON, sans texte autour, sans markdown :\n"
    '{"name": "..."}'
)
