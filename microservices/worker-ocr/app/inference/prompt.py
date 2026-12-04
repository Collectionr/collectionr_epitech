"""The instruction given to the vision-language model, with the picture of the card.

It is written in French and follows the prompt measured during the evaluation of
the model (Models/Qwen_OCR): the reference cards are French, and accuracy figures
only hold for the text they were measured with. It asks for the fields of the
contract (docs/AI/workflow/contrat-backend-worker-ocr.md §5.3), as printed.

Two differences with the prompt of the evaluation:

- None of the examples is a card of the reference set (tests/reference). The model
  copies an example when it cannot read the card: the set code and two of the
  numbers given as examples during the evaluation were the answers expected.
- The rarity is not asked for: its symbol is a few pixels wide at the size the
  picture is given to the model, which then makes one up (README, « Limites
  connues »).

Changing this text changes what the worker answers: bump READING_REVISION
(app/inference/postprocessing.py), it is part of the `model_version` of a result.
"""

_FIELDS = (
    "Cette image doit montrer UNE carte Pokémon. Extrais ces champs :\n"
    "- name : le nom de la carte, grand texte en haut de la carte (ex: "
    "Dracaufeu, Pikachu ex, Mewtwo VSTAR). PAS le nom d'une attaque (Grosse "
    "Morsure, Psyko, etc.).\n"
    "- set_code : le code de l'extension imprimé en bas à gauche de la carte, "
    "avec le code de langue imprimé à sa suite (ex: PAL FR, SVI EN, OBF FR). "
    "C'est un code court de 3 ou 4 lettres majuscules.\n"
    "- set_number : le numéro de la carte, au format XXX/YYY, imprimé en bas à "
    "gauche de la carte, à côté ou sous le set_code (ex: 045/198, 201/165, "
    "TG12/TG30, GG05/GG70).\n"
    '- language : la langue dans laquelle la carte est écrite, "fr" pour le '
    'français ou "en" pour l\'anglais.\n\n'
)

_RULES = (
    "RÈGLES STRICTES — à respecter impérativement :\n"
    "1. Copie EXACTEMENT le texte imprimé sur la carte, lettre par lettre, "
    "chiffre par chiffre. Ne corrige JAMAIS l'orthographe même si un mot "
    "te semble inhabituel (ex: 'Pâtachiot', 'Taupikeau' sont des vrais noms).\n"
    "2. N'INVENTE JAMAIS de numéro ni de code. Si tu ne lis pas clairement un "
    "champ, mets null. Ne devine pas à partir d'une autre carte. Un null est "
    "TOUJOURS préférable à une réponse inventée.\n"
    "3. Le set_number garde ses zéros et ses lettres : '045/198' et non "
    "'45/198', 'TG12/TG30' et non '12/30'.\n"
    "4. Le set_code inclut le code de langue imprimé juste après lui (ex: "
    "PAL FR, SVI EN). Ne le retire pas. Le set_code n'est JAMAIS un morceau du "
    "set_number. Si aucun code d'extension n'est imprimé sur la carte (cartes "
    "anciennes), mets null : ne le déduis ni du nom ni du numéro.\n"
    "5. ATTENTION — NE PAS confondre :\n"
    "   - Le set_number recherché est fait de deux nombres séparés par un slash "
    "(ex: '045/198'), imprimés EN BAS À GAUCHE de la carte, sous le texte des "
    "attaques, à côté du set_code.\n"
    "   - Il ne faut PAS prendre le 'N° XXXX' du Pokédex (ex: 'N° 0404') qui "
    "apparaît dans la bande de description sous l'illustration. Ce n'est pas "
    "le set_number.\n"
    "   - Il ne faut PAS prendre les PV (ex: 'PV 90'), ni les dégâts d'attaque "
    "(ex: '60', '40'), ni l'année, ni le nom de l'illustrateur.\n"
    '6. language vaut "fr" ou "en", sinon null.\n\n'
)

_ANSWER = (
    "Si l'image ne montre aucune carte Pokémon, réponds uniquement :\n"
    '{"card": false}\n'
    "Sinon réponds UNIQUEMENT en JSON, sans texte autour, sans markdown :\n"
    '{"card": true, "name": "...", "set_code": "...", "set_number": "...", '
    '"language": "..."}'
)

CARD_PROMPT = _FIELDS + _RULES + _ANSWER
