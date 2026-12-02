import React from 'react';
import { OpeningStock } from '../inventory';

/**
 * Store Opening Stock — single entry point for posting initial stock balances.
 * Renders the OpeningStock component in Store Department mode: only Item Master
 * Store Items (is_store_item = true) can be selected.
 */
const StoreOpeningStock: React.FC = () => <OpeningStock storeItemsOnly />;

export default StoreOpeningStock;
