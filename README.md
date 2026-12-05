# Deckline

Deckline is a Windows desktop app for managing a Yu-Gi-Oh! card inventory and deck library, and for buying what you are missing from TCGplayer sellers.

- **Decks**: a grid of saved decks (stacked 3-card thumbnails, defaulting to Extra Deck cards; card back when empty). Hover a deck to pick thumbnail cards, clone, or delete. The "+" tile creates a deck.
- **Deck editor**: drag cards between the browser and Main/Extra/Side zones (max 3 copies per card, copies shown side by side). Cards you own show a green tick, allocated by owned count. The cost bar sums market prices, honours "Consider Inventory", flags the most costly card, and opens a price history chart. Test Hand shuffles the main deck and draws on click. Import `.ydk` or text lists into a blank deck, view your inventory read-only, and run the seller search.
- **Inventory**: the cards you own, stacked with a ×N count and no copy limit. Import from `.ydk` or text.
- **Card markers**: "OCG" for cards with no TCG release (no market price), and forbidden / "1" / "2" icons from the current TCG banlist.

## Card data, images and prices

The card database (including TCGplayer market prices and TCG banlist status) comes from one request to the YGOPRODeck API, is cached locally, and refreshes on launch and every 3 hours. Card images are downloaded once and cached (never hotlinked) with a throttled queue well under YGOPRODeck's 20 requests/second limit. On first launch Deckline offers to download every image up front behind a blocking progress bar; otherwise images load as they appear. Settings can start the full download later. Price history is recorded locally from each refresh, so charts build up over time.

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

The buy-list scanner separately reads visible product and seller listings from TCGplayer's public website; it checks up to twelve exact-name matching product printings displayed by the site's price-sorted search, then reads up to 100 pages of seller listings for each printing. It uses 50 listings per page when available and warns if the scan is incomplete. Edition and condition do not affect matching.

The cart planner generates multiple greedy and seller-seeded plans, then makes a regrouping pass over one- or two-card seller packages to move cards into larger selected stores when stock is available within the configured per-card wiggle room. It presents Cheapest Plan first, Most Cards per Seller second regardless of cost, followed by alternatives ranked by complete quantities, fewest sellers, then estimated delivered cost. Use the plan arrows to compare alternatives. It excludes a listing when its displayed seller is TCGplayer Direct, applies the configured price/rating/sales filters, and estimates one shipping charge per seller using the listing's displayed free-shipping threshold. When shipping is not shown, the app marks the package and overall total incomplete rather than treating unknown shipping as free. Seller tenure is not exposed in the public listing rows; a nonzero tenure filter therefore excludes listings whose age cannot be verified. Listings, inventory, and shipping can change, and TCGplayer's final cart is authoritative. Direct-fulfilled offers from named independent sellers are marked separately; only TCGplayer Direct as the seller is excluded.

This is public-page reading, not an official TCGplayer API integration. The scanner uses the same public search and product pages a shopper can open in a browser; it does not bypass sign-in, bot challenges, or access restrictions. TCGplayer may change the page layout or limit requests. The app reports blocked/unavailable searches and provides per-card manual search links rather than fabricating results. Because only the first page of price-sorted product results and up to twelve printings are inspected, and listing scans may be capped or interrupted, the seller plan is a useful shortlist, not a guarantee of the globally cheapest possible cart.
