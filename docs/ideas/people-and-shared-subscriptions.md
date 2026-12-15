# People & Shared Subscriptions Quick Workflows

## Problem Statement
Come potremmo trasformare la registrazione mensile di Spotify e iCloud+ — inclusi membri, pesi, centesimo di scarto e pagamento misto Apple Credit/carta — in un flusso da pochi secondi, verificabile in anteprima prima dell'invio e costruito su un'entità `Person` multi-valuta riusabile, mantenendo Firefly III come unica source of truth?

## Recommended Direction
**Direzione A — "Lean Companion, Live Firefly Truth"**, consegnata in **2 PR separate e sequenziali**:

1. **PR 1 — `People` Foundation ([#92](https://github.com/fabriziocacicia/my-firefly/issues/92)):** entità `Person` di prima classe con associazione multi-account Firefly (`expense`, `liabilities` IOU, `revenue` Margins), con unicità di **al massimo 1 account per `(person, account_type, currency_code)`** e unicità globale per `firefly_account_id`. Gestibile nel nuovo tab `People` di *Accounts & Chains* (con creazione manuale e **Smart Suggest** dai prefissi `IOU` / `Margins` su Firefly) e creabile/associabile al volo classificando un Expense account come `person` (mantenendo coerente `AccountMetadata.role = person`).
2. **PR 2 — Shared Subscriptions in `Quick Workflows` ([#2](https://github.com/fabriziocacicia/my-firefly/issues/2)):** modello locale data-driven per i soli metadati di configurazione (`SharedSubscription`, `SharedSubscriptionMember`), ma UI V1 focalizzata su **Spotify** e **iCloud+** direttamente dentro `Quick Workflows` (card di registrazione rapida + pannello/drawer "Configura" per membri da `People`, quote/pesi interi, totale e template Firefly). In esecuzione: data/ora, mese di riferimento precompilato (corrente per Spotify, successivo per iCloud+), saldo live `Apple App Store Balance` proposto (non imposto) per iCloud+, preview interattiva delle 1–2 transazioni Firefly con click per spostare il `-0,01 €` (default tu) e override usa-e-getta del mese, warning anti-duplicato live su Firefly e memoria dell'ultima carta usata.

## Key Assumptions to Validate
- [ ] **Coerenza `AccountMetadata(role=person)` ↔ `PersonAccountLink`:** migrare/sincronizzare eventuali Expense account già classificati `person` senza creare due fonti di verità locali contrastanti.
- [ ] **Fallback `currency_code` su Firefly:** verificare che `currency_code` sia sempre valorizzato su tutti gli account collegabili (o definire fallback esplicito alla valuta primaria Firefly) per far rispettare in modo affidabile l'unicità per valuta.
- [ ] **Edge case pagamento misto iCloud+:** validare con test unitari sia i casi standard (Apple Balance copre solo parte della tua quota, o quote intere amici + parte della tua quota) sia il caso limite in cui una quota amico deve per forza essere spezzata, evidenziandolo nella preview.
- [ ] **Latenza apertura `Quick Workflows`:** verificare che lettura live di saldo `Apple App Store Balance` e controllo anti-duplicato su Firefly siano paralleli e non blocchino la compilazione del form.

## MVP Scope
**In (PR 1 — [#92](https://github.com/fabriziocacicia/my-firefly/issues/92) People):**
- Modello `Person` + `PersonAccountLink` (unicità per tipo + valuta, 1 Firefly account → max 1 Person).
- Tab `People` in *Accounts & Chains* con CRUD + Smart Suggest dai prefissi `IOU` / `Margins` di Firefly.
- Integrazione con `AccountClassificationModal` (crea/collega `Person` quando `role = person`, scollega se cambia ruolo).

**In (PR 2 — [#2](https://github.com/fabriziocacicia/my-firefly/issues/2) Shared Subscriptions & Quick Workflows):**
- Modello configurazione modulare `SharedSubscription` + `SharedSubscriptionMember` con preset/configurazione per **Spotify** e **iCloud+**.
- Sostituzione del vecchio *Family Subscription Replicator* in `Quick Workflows` con card Spotify + iCloud+ e configurazione integrata (membri, pesi, totale, expense account, bill, tag, categorie).
- Esecuzione con data/ora, mese italiano precompilato, saldo live Apple Balance (proposto e modificabile), preview interattiva (sposta `-0,01 €`, override mensile), warning anti-duplicato live da Firefly, memoria ultima carta.

## Not Doing (and Why)
- **Pagina `Subscriptions` dedicata in navbar, ricorrenze e riconoscimento storico Spotify/iCloud+** *(Posticipato → [#79](https://github.com/fabriziocacicia/my-firefly/issues/79))* — oggi ci sono solo 2 configurazioni quasi statiche; la pagina top-level ha senso quando arrivano calendario, ricorrenze e storico. In `#79` andrà gestito anche il caso storico dei `0,01 €` di scarto registrati sui `Margins` account quando in passato un amico pagava a cifra tonda (es. `5,00 €` su quota `4,99 €`).
- **Uso operativo dei `Margins` e gestione prestiti/saldi/rimborsi di `Person`** *(Posticipato → [#80](https://github.com/fabriziocacicia/my-firefly/issues/80) e [#82](https://github.com/fabriziocacicia/my-firefly/issues/82))* — fuori perimetro di Issue `#2`; PR 1 prepara già i link multi-currency necessari.
- **Altri shortcut della Issue `#2` (*Autolavaggio X*, *Soldi trovati*) e revisione *Buoni Pasto*** *(Posticipato → [#2](https://github.com/fabriziocacicia/my-firefly/issues/2) / follow-up)* — per mantenere PR piccole e consegnabili subito.
- **Builder UI per abbonamenti condivisi arbitrari e supporto valute ≠ EUR negli abbonamenti** *(Posticipato → V2)* — il backend è già estensibile/data-driven, ma la UI V1 resta snella su Spotify e iCloud+ in EUR.
- **Creazione account Firefly dalla companion o copia locale di saldi/nomi** *(Non-obiettivo architetturale)* — Firefly III rimane l'unica source of truth finanziaria.
- **Clone euristico del template dall'ultima transazione Firefly** *(Scartato)* — troppo fragile rispetto a mesi anomali o tag/split atipici.

## Open Questions (da chiudere nella Spec)
- Comportamento esatto del primo setup di Spotify e iCloud+ (es. seed con i valori/tag di default che poi si collegano agli account Firefly reali nella configurazione, oppure creazione guidata al primo accesso).
- Dettaglio della migrazione/sincronizzazione di eventuali `AccountMetadata(role=person)` già presenti sul DB locale verso `PersonAccountLink`.
- Fallback esatto per `currency_code` nullo/assente sugli account Firefly al momento dell'associazione.
