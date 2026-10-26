# Deckline

Deckline is a Windows desktop companion for planning Yu-Gi-Oh! card purchases. It imports `.ydk` files and quantity/name text lists, supports manual card entry, checks names against YGOPRODeck, compares a desired deck with an optional collection, and searches TCGplayer's public product and seller listing pages for buy-list candidates.

## Run and build

Install Node.js LTS, then run:

```powershell
npm install
npm test
npm start
npm run dist
```

The Windows NSIS installer is written to `dist/`.

## Card and seller data

Card-name checks use the public YGOPRODeck API. Card responses are cached locally for 12 hours. The deck statistics use YGOPRODeck's TCGplayer market-price snapshot. The buy-list scanner separately reads visible product and seller listings from TCGplayer's public website; it checks up to twelve exact-name matching product printings displayed by the site's price-sorted search, then reads the seller listings shown for each printing. Edition and condition do not affect matching.

The cart planner generates multiple greedy and seller-seeded plans, then makes a regrouping pass over one- or two-card seller packages to move cards into larger selected stores when stock is available within the configured per-card wiggle room. It presents Cheapest Plan first, Most Cards per Seller second regardless of cost, followed by alternatives ranked by complete quantities, fewest sellers, then estimated delivered cost. Use the plan arrows to compare alternatives. It excludes a listing when its displayed seller is TCGplayer Direct, applies the configured price/rating/sales filters, and estimates one shipping charge per seller using the listing's displayed free-shipping threshold. When shipping is not shown, the app marks the package and overall total incomplete rather than treating unknown shipping as free. Seller tenure is not exposed in the public listing rows; a nonzero tenure filter therefore excludes listings whose age cannot be verified. Listings, inventory, and shipping can change, and TCGplayer's final cart is authoritative. Direct-fulfilled offers from named independent sellers are marked separately; only TCGplayer Direct as the seller is excluded.

This is public-page reading, not an official TCGplayer API integration. The scanner uses the same public search and product pages a shopper can open in a browser; it does not bypass sign-in, bot challenges, or access restrictions. TCGplayer may change the page layout or limit requests. The app reports blocked/unavailable searches and provides per-card manual search links rather than fabricating results. Because only the first page of price-sorted product results and the listings shown for up to twelve printings are inspected, the seller plan is a useful shortlist, not a guarantee of the globally cheapest possible cart.
