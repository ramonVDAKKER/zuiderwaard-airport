# Zuiderwaard Airport planningsspel

Prototype van een planningsspel voor de vertrekfilters van een fictieve luchthaven.
Je legt acht weken vooruit security lanes vast, stuurt bij op D-3 met time slots en speelt
de dag per kwartier met flow balancing, handmatig of met een automatische piloot.
Daarna vergelijkt het spel plannen over 200 gesimuleerde dagen en laat het zien wat er met
de forecast gebeurt als de data niet voor interventies wordt gecorrigeerd.

De luchthaven, het vluchtschema en alle bedragen zijn verzonnen en niet gekalibreerd.

## Bestanden

- `index.html`: pagina en opmaak
- `sim.js`: simulatiekern (wachtrijmodel per kwartier, scenario's, planmethodes, leercyclus); draait ook in Node
- `game.js`: de vijf fases, grafieken en bediening

Er is geen build-stap en geen backend. Open `index.html` of host de map als statische site.
De lettertypen komen van Google Fonts; zonder internet valt de pagina terug op systeemlettertypen.

## Simulatie los gebruiken

```js
const S = require('./sim.js');
const fc = S.forecast(400, 1000);
const plan = S.planFor(fc.q(0.85));
console.log(S.evaluate(plan, { auto: fc.mean }, 200, 5000).mean);
```
