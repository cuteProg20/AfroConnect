import {
  buyersDB,
  farmersDB,
  marketPricesDB,
  transactionsDB,
  ussdSessionsDB
} from '../services/databaseService.js';

import smsService from '../services/smsService.js';

const sessions = new Map();

// Extended USSD session timeout (default: 15 minutes, configurable via env)
const USSD_SESSION_TIMEOUT_MS = Number(process.env.USSD_SESSION_TIMEOUT_MS) || 15 * 60 * 1000;

const CROPS = [
  { key: 'mahindi', label: 'Mahindi' },
  { key: 'mpunga', label: 'Mpunga' },
  { key: 'maharage', label: 'Maharage' },
  { key: 'alizeti', label: 'Alizeti' }
];

const CROP_ALIASES = {
  mpunga: ['mpunga', 'mchele'],
  mchele: ['mchele', 'mpunga']
};

const REGION_MARKET_ALIASES = {
  'dar es salaam': ['dar es salaam', 'kariakoo', 'tandale', 'buguruni', 'ilala', 'mwenge', 'temeke'],
  kilimanjaro: ['kilimanjaro', 'moshi']
};

const REGION_PAGES = [
  ['Dodoma', 'Morogoro', 'Dar es Salaam', 'Mwanza', 'Arusha'],
  ['Mbeya', 'Kilimanjaro', 'Tanga', 'Mtwara', 'Iringa']
];

const welcomeMenu = `Karibu AgriConnect Tanzania
1. Jisajili kama Mkulima
2. Jisajili kama Mnunuzi
3. Bei za Soko
4. Oda za Biashara
5. Akaunti Yangu
6. Msaada
7. Ondoka`;

const farmerMenu = `Karibu AgriConnect Mkulima
1. Uza Mazao
2. Oda za Biashara
3. Akaunti Yangu
4. Msaada
5. Ondoka`;

const buyerMenu = `Karibu AgriConnect Mnunuzi
1. Bei za Soko
2. Akaunti Yangu
3. Msaada
4. Ondoka`;

function con(text) {
  return `CON ${text}`;
}

function end(text) {
  return `END ${text}`;
}

function createOrderNumber() {
  const date = new Date();
  const yyyymm = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
  const sequence = String(Date.now()).slice(-6);
  return `AGC${yyyymm}${sequence}`;
}

function formatAmount(amount) {
  return Number(amount).toLocaleString('en-US');
}

function positiveInteger(value) {
  if (!/^\d+$/.test(String(value).trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function cropFromSelection(input) {
  const index = Number(input) - 1;
  return CROPS[index] || null;
}

function cropAliasesFor(cropName) {
  const normalized = String(cropName || '').trim().toLowerCase();
  return CROP_ALIASES[normalized] || [normalized];
}

function cropMatches(dbCropType, selectedCropName) {
  const normalizedDb = String(dbCropType || '').trim().toLowerCase();
  return cropAliasesFor(selectedCropName).includes(normalizedDb);
}

function locationMatchesRegion(marketLocation, region) {
  if (!marketLocation) return true;
  const normalizedLoc = String(marketLocation).toLowerCase();
  const normalizedRegion = String(region || '').trim().toLowerCase();
  const aliases = REGION_MARKET_ALIASES[normalizedRegion] || [normalizedRegion];
  return aliases.some((alias) => normalizedLoc.includes(alias));
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function resolveSessionExpiresAt(storedRecord) {
  const explicitExpires =
    parseTimestampMs(storedRecord?.expires_at) ??
    parseTimestampMs(storedRecord?.user_data?.expiresAt);
  if (explicitExpires !== null) return explicitExpires;

  const updatedMs = parseTimestampMs(storedRecord?.updated_at);
  return updatedMs !== null ? updatedMs + USSD_SESSION_TIMEOUT_MS : Date.now() + USSD_SESSION_TIMEOUT_MS;
}

function isExpired(expiresAt) {
  return typeof expiresAt === 'number' && Date.now() > expiresAt;
}

function cropMenuText() {
  return `Chagua Zao
${CROPS.map((crop, index) => `${index + 1}. ${crop.label}`).join('\n')}
0. Rudi`;
}

function regionMenuText(pageIndex) {
  const regions = REGION_PAGES[pageIndex];
  const lines = regions.map((region, index) => `${index + 1}. ${region}`);
  lines.push(pageIndex === 0 ? '6. Ifuatayo' : '6. Kurudi nyuma');
  lines.push('0. Rudi');
  return `Chagua Mkoa\n${lines.join('\n')}`;
}

async function loadSession(sessionId, phoneNumber) {
  if (sessions.has(sessionId)) {
    const session = sessions.get(sessionId);
    if (isExpired(session.expiresAt)) {
      sessions.delete(sessionId);
      await ussdSessionsDB.delete(sessionId);
    } else {
      if (session.phoneNumber === phoneNumber) {
        session.expiresAt = Date.now() + USSD_SESSION_TIMEOUT_MS;
        return session;
      }
      return null;
    }
  }

  const stored = await ussdSessionsDB.getBySessionId(sessionId);
  if (stored.success && stored.data) {
    const expiresAt = resolveSessionExpiresAt(stored.data);
    if (isExpired(expiresAt)) {
      await ussdSessionsDB.delete(sessionId);
    } else {
      if (stored.data.phone_number !== phoneNumber) return null;
      const { history = [], expiresAt: _ignored, ...cleanUserData } = stored.data.user_data || {};
      const session = {
        phoneNumber: stored.data.phone_number || phoneNumber,
        currentMenu: stored.data.current_menu || 'main',
        userData: cleanUserData,
        step: stored.data.step || 0,
        userType: stored.data.user_type || null,
        history,
        expiresAt: Date.now() + USSD_SESSION_TIMEOUT_MS
      };
      sessions.set(sessionId, session);
      return session;
    }
  }

  const session = {
    phoneNumber,
    currentMenu: 'main',
    userData: {},
    step: 0,
    userType: null,
    history: [],
    expiresAt: Date.now() + USSD_SESSION_TIMEOUT_MS
  };
  sessions.set(sessionId, session);
  return session;
}

async function persistSession(sessionId, session) {
  session.expiresAt = Date.now() + USSD_SESSION_TIMEOUT_MS;
  sessions.set(sessionId, session);
  const userData = {
    ...session.userData,
    history: session.history || [],
    expiresAt: session.expiresAt
  };
  await ussdSessionsDB.upsert({
    session_id: sessionId,
    phone_number: session.phoneNumber,
    current_menu: session.currentMenu,
    user_data: userData,
    step: session.step,
    user_type: session.userType
  });
}

async function findMatchingFarmer(cropName, region) {
  const cropTerms = cropAliasesFor(cropName);
  for (const location of [region, null]) {
    for (const cropTerm of cropTerms) {
      const result = await farmersDB.getByCropAndLocation(cropTerm, location);
      if (result.success && result.data.length > 0) {
        return result.data[0];
      }
    }
  }
  return null;
}

async function resolveRegisteredRole(phoneNumber) {
  const farmer = await farmersDB.getByPhone(phoneNumber);
  if (farmer.success && farmer.data) {
    return { role: 'farmer', record: farmer.data };
  }

  const buyer = await buyersDB.getByPhone(phoneNumber);
  if (buyer.success && buyer.data) {
    return { role: 'buyer', record: buyer.data };
  }

  return null;
}

function pushHistory(session) {
  session.history = session.history || [];
  if (session.history[session.history.length - 1] !== session.currentMenu) {
    session.history.push(session.currentMenu);
  }
}

function goBack(session) {
  session.history = session.history || [];
  const previous = session.history.pop();
  if (previous) {
    session.currentMenu = previous;
    session.step = 0;
  } else if (session.userType === 'farmer') {
    session.currentMenu = 'farmer_menu';
  } else if (session.userType === 'buyer') {
    session.currentMenu = 'buyer_menu';
  } else {
    session.currentMenu = 'main';
  }
  return null;
}

async function handleMain(input, session) {
  if (session.userType === 'farmer') {
    session.currentMenu = 'farmer_menu';
    return con(farmerMenu);
  }
  if (session.userType === 'buyer') {
    session.currentMenu = 'buyer_menu';
    return con(buyerMenu);
  }

  switch (input) {
    case '1':
      session.currentMenu = 'register_farmer_name';
      session.step = 1;
      return con('Usajili wa Mkulima\nIngiza jina lako:');
    case '2':
      session.currentMenu = 'register_buyer_name';
      session.step = 1;
      return con('Usajili wa Mnunuzi\nIngiza jina la biashara yako:');
    case '3':
      pushHistory(session);
      session.currentMenu = 'market_crop';
      return con(cropMenuText());
    case '4':
      pushHistory(session);
      session.currentMenu = 'orders';
      return con(`Oda za Biashara
1. Oda mpya
2. Oda zinazosubiri
3. Oda zilizothibitishwa
4. Oda zilizokamilika
0. Rudi`);
    case '5':
      pushHistory(session);
      session.currentMenu = 'account';
      return con(`Akaunti Yangu
1. Historia ya miamala
2. Malipo yanayosubiri
3. Ombi la kutoa fedha
0. Rudi`);
    case '6':
      pushHistory(session);
      session.currentMenu = 'help';
      return con(`Msaada
1. Jinsi ya kuuza mazao
2. Jinsi ya kununua mazao
3. Usaidizi wa malipo
4. Wasiliana na huduma
0. Rudi`);
    case '7':
    case '0':
      return end('Asante kwa kutumia AgriConnect Tanzania!');
    default:
      return con(welcomeMenu);
  }
}

async function handleFarmerRegistration(input, session) {
  if (input === '0') {
    session.currentMenu = 'main';
    session.userData = {};
    return con(welcomeMenu);
  }
  switch (session.currentMenu) {
    case 'register_farmer_name':
      if (!input.trim()) return con('Ingiza jina lako sahihi:');
      session.userData.name = input.trim();
      session.currentMenu = 'register_farmer_location';
      return con('Ingiza eneo lako (mkoa/mji):');
    case 'register_farmer_location':
      if (!input.trim()) return con('Ingiza eneo sahihi (mkoa/mji):');
      session.userData.location = input.trim();
      session.currentMenu = 'register_farmer_crop';
      return con(`Chagua aina ya mazao:\n${CROPS.map((crop, index) => `${index + 1}. ${crop.label}`).join('\n')}`);
    case 'register_farmer_crop': {
      const crop = cropFromSelection(input);
      if (!crop) return con(`Chagua zao sahihi:\n${CROPS.map((item, index) => `${index + 1}. ${item.label}`).join('\n')}`);
      session.userData.cropType = crop.label;
      session.currentMenu = 'register_farmer_confirm';
      return con(`Thibitisha Usajili
Jina: ${session.userData.name}
Eneo: ${session.userData.location}
Zao: ${session.userData.cropType}
1. Thibitisha
2. Ghairi`);
    }
    case 'register_farmer_confirm':
      if (input === '2') {
        session.currentMenu = 'main';
        session.userData = {};
        return con(welcomeMenu);
      }
      if (input !== '1') return con('Chagua 1 kuthibitisha au 2 kughairi.');
      const result = await farmersDB.create({
        name: session.userData.name,
        phone: session.phoneNumber,
        location: session.userData.location,
        crop_type: session.userData.cropType,
        farm_size: ''
      });
      if (!result.success) {
        return con('Usajili haukukamilika. Jaribu tena.\n1. Jaribu tena\n2. Ghairi');
      }
      session.userType = 'farmer';
      session.currentMenu = 'farmer_menu';
      session.userData = {};
      session.history = [];
      try {
        await smsService.sendSMS(
          session.phoneNumber,
          `Hongera, usajili wako kama mkulima umefanikiwa kwa AgriConnect Tanzania.`
        );
      } catch (error) {
        console.error('Farmer welcome SMS failed:', error);
      }
      return con(farmerMenu);
    default:
      return con(welcomeMenu);
  }
}

async function handleBuyerRegistration(input, session) {
  if (input === '0') {
    session.currentMenu = 'main';
    session.userData = {};
    return con(welcomeMenu);
  }
  switch (session.currentMenu) {
    case 'register_buyer_name':
      if (!input.trim()) return con('Ingiza jina la biashara yako:');
      session.userData.name = input.trim();
      session.currentMenu = 'register_buyer_location';
      return con('Ingiza eneo la biashara (mkoa/mji):');
    case 'register_buyer_location':
      if (!input.trim()) return con('Ingiza eneo sahihi la biashara:');
      session.userData.location = input.trim();
      session.currentMenu = 'register_buyer_confirm';
      return con(`Thibitisha Usajili
Jina: ${session.userData.name}
Eneo: ${session.userData.location}
1. Thibitisha
2. Ghairi`);
    case 'register_buyer_confirm':
      if (input === '2') {
        session.currentMenu = 'main';
        session.userData = {};
        return con(welcomeMenu);
      }
      if (input !== '1') return con('Chagua 1 kuthibitisha au 2 kughairi.');
      const result = await buyersDB.create({
        name: session.userData.name,
        phone: session.phoneNumber,
        email: null,
        location: session.userData.location,
        business_type: '',
        interested_crops: [],
        payment_terms: ''
      });
      if (!result.success) {
        return con('Usajili haukukamilika. Jaribu tena.\n1. Jaribu tena\n2. Ghairi');
      }
      session.userType = 'buyer';
      session.currentMenu = 'buyer_menu';
      session.userData = {};
      session.history = [];
      try {
        await smsService.sendSMS(
          session.phoneNumber,
          'Hongera, usajili wako kama mnunuzi umefanikiwa kwa AgriConnect Tanzania.'
        );
      } catch (error) {
        console.error('Buyer welcome SMS failed:', error);
      }
      return con(buyerMenu);
    default:
      return con(welcomeMenu);
  }
}

async function handleFarmerMenu(input, session) {
  switch (input) {
    case '1':
      pushHistory(session);
      session.currentMenu = 'sell_crop';
      return con(`Weka Mazao\n${cropMenuText()}`);
    case '2':
      pushHistory(session);
      session.currentMenu = 'orders';
      return con(`Oda za Biashara
1. Oda mpya
2. Oda zinazosubiri
3. Oda zilizothibitishwa
4. Oda zilizokamilika
0. Rudi`);
    case '3':
      pushHistory(session);
      session.currentMenu = 'account';
      return con(`Akaunti Yangu
1. Historia ya miamala
2. Malipo yanayosubiri
3. Ombi la kutoa fedha
0. Rudi`);
    case '4':
      pushHistory(session);
      session.currentMenu = 'help';
      return con(`Msaada
1. Jinsi ya kuuza mazao
2. Jinsi ya kununua mazao
3. Usaidizi wa malipo
4. Wasiliana na huduma
0. Rudi`);
    case '5':
    case '0':
      return end('Asante kwa kutumia AgriConnect Tanzania!');
    default:
      return con(farmerMenu);
  }
}

async function handleBuyerMenu(input, session) {
  switch (input) {
    case '1':
      pushHistory(session);
      session.currentMenu = 'buyer_crop';
      session.userData.regionPage = 0;
      return con(cropMenuText());
    case '2':
      pushHistory(session);
      session.currentMenu = 'account';
      return con(`Akaunti Yangu
1. Historia ya miamala
2. Malipo yanayosubiri
3. Ombi la kutoa fedha
0. Rudi`);
    case '3':
      pushHistory(session);
      session.currentMenu = 'help';
      return con(`Msaada
1. Jinsi ya kuuza mazao
2. Jinsi ya kununua mazao
3. Usaidizi wa malipo
4. Wasiliana na huduma
0. Rudi`);
    case '4':
    case '0':
      return end('Asante kwa kutumia AgriConnect Tanzania!');
    default:
      return con(buyerMenu);
  }
}

async function handleSellProduce(input, session) {
  switch (session.currentMenu) {
    case 'sell_crop': {
      const crop = cropFromSelection(input);
      if (!crop) return con(`Chagua zao sahihi:\n${cropMenuText()}`);
      session.userData.crop = crop.label;
      session.currentMenu = 'sell_price';
      return con('Weka Bei kwa Kilo\nWeka bei ya kilo moja kwa TZS.\nMfano: 1200');
    }
    case 'sell_price': {
      const price = positiveInteger(input);
      if (!price) return con('Weka bei sahihi ya TZS kwa kila kilo.\nMfano: 1200');
      session.userData.price = price;
      session.currentMenu = 'sell_quantity';
      return con('Weka Kiasi\nWeka kiasi kinachopatikana kwa kilo.\nMfano: 500');
    }
    case 'sell_quantity': {
      const quantity = positiveInteger(input);
      if (!quantity) return con('Weka kiasi sahihi cha kilo.\nMfano: 500');
      session.userData.quantity = quantity;
      session.currentMenu = 'sell_confirm';
      return con(`Thibitisha Taarifa
Zao: ${session.userData.crop}
Bei: TZS ${formatAmount(session.userData.price)} kwa kilo
Kiasi: ${session.userData.quantity} KG
1. Thibitisha
2. Ghairi`);
    }
    case 'sell_confirm':
      if (input === '2') {
        session.currentMenu = 'farmer_menu';
        session.userData = {};
        return con(farmerMenu);
      }
      if (input !== '1') return con('Chagua 1 kuthibitisha au 2 kughairi.');

      const farmer = await farmersDB.getByPhone(session.phoneNumber);
      if (farmer.success && farmer.data) {
        const updateResult = await farmersDB.update(farmer.data.id, {
          crop_type: session.userData.crop,
          farm_size: `${session.userData.quantity} kg @ TSh ${session.userData.price}/kg`
        });
        if (!updateResult.success) {
          return con('Taarifa za zao hazikuhifadhiwa. Jaribu tena.');
        }
      }
      session.currentMenu = 'farmer_menu';
      const crop = session.userData.crop;
      session.userData = {};
      try {
        await smsService.sendSMS(
          session.phoneNumber,
          `Hongera! Umefanikiwa kuweka ${crop} kwenye AgriConnect Tanzania.`
        );
      } catch (error) {
        console.error('Produce listing SMS failed:', error);
      }
      return end('Hongera! Umefanikiwa kuweka zao lako kwenye AgriConnect Tanzania. Wanunuzi sasa wanaweza kuona zao lako na bei uliyoweka.');
    default:
      return con(farmerMenu);
  }
}

async function handleBuyerSearch(input, session) {
  switch (session.currentMenu) {
    case 'buyer_crop': {
      if (input === '5') {
        return con(`Zao lingine halijawekwa kwenye menyu hii kwa sasa.\n${cropMenuText()}`);
      }
      const crop = cropFromSelection(input);
      if (!crop) return con(cropMenuText());
      session.userData.crop = crop.label;
      session.userData.regionPage = 0;
      session.currentMenu = 'buyer_region';
      return con(regionMenuText(0));
    }
    case 'buyer_region':
      if (input === '6') {
        session.userData.regionPage = session.userData.regionPage === 0 ? 1 : 0;
        return con(regionMenuText(session.userData.regionPage));
      }
      const regionIndex = Number(input) - 1;
      const regionPage = session.userData.regionPage || 0;
      const regions = REGION_PAGES[regionPage];
      if (!regions[regionIndex]) return con(regionMenuText(regionPage));
      session.userData.region = regions[regionIndex];
      session.currentMenu = 'buyer_market';

      const priceResult = await marketPricesDB.getAll();
      const matchingPrices = priceResult.success
        ? priceResult.data.filter((item) =>
            cropMatches(item.crop_type, session.userData.crop) &&
            locationMatchesRegion(item.market_location, session.userData.region)
          )
        : [];

      if (matchingPrices.length === 0) {
        return con(`Hakuna zao la ${session.userData.crop} lililoripotiwa ${session.userData.region} kwa sasa.\n0. Rudi`);
      }

      const price = matchingPrices[0];
      session.userData.price = Number(price.price);
      const marketText = `${session.userData.crop} - TZS ${formatAmount(price.price)} kwa kilo
Mkoa: ${session.userData.region}
Inapatikana
1. Weka kiasi cha kuagiza
0. Rudi`;
      return con(marketText);
    case 'buyer_market':
      if (input === '1') {
        session.currentMenu = 'buyer_quantity';
        return con('Weka Kiasi cha Kuagiza\nWeka kiasi kwa kilo.\nMfano: 500');
      }
      return con('Chagua 1 kuagiza au 0 kurudi.');
    case 'buyer_quantity': {
      const quantity = positiveInteger(input);
      if (!quantity) return con('Weka kiasi sahihi cha kilo.\nMfano: 500');
      session.userData.quantity = quantity;
      session.currentMenu = 'buyer_confirm';
      const total = quantity * session.userData.price;
      session.userData.total = total;
      return con(`Thibitisha Oda
Zao: ${session.userData.crop}
Mkoa: ${session.userData.region}
Kiasi: ${quantity} KG
Bei: TZS ${formatAmount(session.userData.price)} kwa kilo
Jumla: TZS ${formatAmount(total)}
1. Thibitisha
2. Ghairi`);
    }
    case 'buyer_confirm':
      if (input === '2') {
        session.currentMenu = 'buyer_menu';
        session.userData = {};
        return con(buyerMenu);
      }
      if (input !== '1') return con('Chagua 1 kuthibitisha au 2 kughairi.');

      const buyer = await buyersDB.getByPhone(session.phoneNumber);
      if (!buyer.success || !buyer.data) {
        return con('Akaunti ya mnunuzi haijapatikana. Tafadhali jisajili tena.');
      }

      const orderNumber = createOrderNumber();
      const matchedFarmer = await findMatchingFarmer(session.userData.crop, session.userData.region);
      if (!matchedFarmer) {
        return con('Hakuna mkulima aliyeonekana kwa oda hii. Jaribu mkoa au zao lingine.');
      }
      const farmerId = matchedFarmer.id;

      const transaction = await transactionsDB.create({
        farmer_id: farmerId,
        buyer_id: buyer.data.id,
        crop_type: session.userData.crop,
        quantity: session.userData.quantity,
        unit: 'kg',
        price_per_unit: session.userData.price,
        total_amount: session.userData.total,
        currency: 'TSh',
        delivery_date: null,
        delivery_location: session.userData.region,
        payment_method: 'mobile_money',
        status: 'pending',
        payment_status: 'pending',
        notes: `USSD order ${orderNumber}; payment reference ${orderNumber}`
      });

      if (!transaction.success) {
        return con('Oda haikuhifadhiwa. Jaribu tena baada ya muda.');
      }

      try {
        await smsService.sendSMS(
          session.phoneNumber,
          `AgriConnect Tanzania: Oda yako imepokelewa kwa mafanikio. Namba ya Oda: ${orderNumber}. Kiasi: ${session.userData.quantity} KG. Jumla: TZS ${formatAmount(session.userData.total)}. Tumia namba hii kama kumbukumbu ya malipo.`
        );
      } catch (error) {
        console.error('Buyer order SMS failed:', error);
      }

      session.currentMenu = 'buyer_menu';
      session.userData = {};
      return end(`Oda yako imepokelewa kwa mafanikio.
Namba ya Oda: ${orderNumber}
Tumia namba hii kama kumbukumbu ya malipo.`);
    default:
      return con(buyerMenu);
  }
}

async function handleOrders(input, session) {
  if (input === '0') {
    goBack(session);
    return con(session.userType === 'farmer' ? farmerMenu : session.userType === 'buyer' ? buyerMenu : welcomeMenu);
  }

  const statusMap = {
    '1': 'pending',
    '2': 'pending',
    '3': 'confirmed',
    '4': 'completed'
  };
  const status = statusMap[input];
  if (!status) return con(`Oda za Biashara
1. Oda mpya
2. Oda zinazosubiri
3. Oda zilizothibitishwa
4. Oda zilizokamilika
0. Rudi`);

  let result;
  if (session.userType === 'farmer') {
    const farmer = await farmersDB.getByPhone(session.phoneNumber);
    result = farmer.success && farmer.data
      ? await transactionsDB.getAll({ farmerId: farmer.data.id, status })
      : { success: true, data: [] };
  } else if (session.userType === 'buyer') {
    const buyer = await buyersDB.getByPhone(session.phoneNumber);
    result = buyer.success && buyer.data
      ? await transactionsDB.getAll({ buyerId: buyer.data.id, status })
      : { success: true, data: [] };
  } else {
    result = { success: true, data: [] };
  }

  if (!result.success || !result.data.length) {
    return end('Hakuna oda katika kundi hili kwa sasa.');
  }

  const lines = result.data.slice(0, 3).map((transaction, index) =>
    `${index + 1}. ${transaction.crop_type} ${transaction.quantity}${transaction.unit || 'kg'} - ${transaction.status}`
  );
  return end(`Oda zako:\n${lines.join('\n')}`);
}

async function handleSimpleMenu(input, session) {
  if (input === '0') {
    goBack(session);
    return con(session.userType === 'farmer' ? farmerMenu : session.userType === 'buyer' ? buyerMenu : welcomeMenu);
  }

  if (session.currentMenu === 'market_crop') {
    if (input === '0') {
      session.currentMenu = 'main';
      return con(welcomeMenu);
    }
    const crop = cropFromSelection(input);
    if (!crop) return con(cropMenuText());
    const priceResult = await marketPricesDB.getAll();
    const prices = priceResult.success
      ? priceResult.data.filter((item) => cropMatches(item.crop_type, crop.label))
      : [];
    if (!prices.length) return end(`Hakuna bei ya ${crop.label} iliyorekodiwa kwa sasa.`);
    const lines = prices.slice(0, 3).map((item) =>
      `${crop.label}: TZS ${formatAmount(item.price)} kwa kilo\nEneo: ${item.market_location || 'Hakijatajwa'}`
    );
    return end(lines.join('\n\n'));
  }

  if (session.currentMenu === 'account') {
    switch (input) {
      case '1':
        return end('Historia ya miamala: hakukuwa na muamala uliorekodiwa katika kikao hiki.');
      case '2':
        return end('Malipo yanayosubiri: hakuna malipo yaliyorekodiwa.');
      case '3':
        return con('Ombi la kutoa fedha limeanza. Utatumiwa maelekezo kwa SMS.');
      default:
        return con(`Akaunti Yangu
1. Historia ya miamala
2. Malipo yanayosubiri
3. Ombi la kutoa fedha
0. Rudi`);
    }
  }

  if (session.currentMenu === 'help') {
    const helpText = {
      '1': 'Ili kuuza mazao, chagua Uza Mazao kisha weka zao, bei na kiasi.',
      '2': 'Ili kununua mazao, chagua Bei za Soko, kisha chagua zao na mkoa.',
      '3': 'Malipo yanathibitishwa kwa namba ya oda. Wasiliana na msaada wa AgriConnect.',
      '4': 'Huduma ya msaada: +255 123 456 789'
    };
    return helpText[input]
      ? end(helpText[input])
      : con(`Msaada
1. Jinsi ya kuuza mazao
2. Jinsi ya kununua mazao
3. Usaidizi wa malipo
4. Wasiliana na huduma
0. Rudi`);
  }

  return con(welcomeMenu);
}

export const handleUSSD = async (req, res) => {
  try {
    const {
      sessionId,
      phoneNumber,
      text
    } = req.body;

    if (!sessionId || !phoneNumber) {
      return res.status(400).send(end('Samahani, taarifa za simu au kikao hazijakamilika.'));
    }

    const loadedSession = await loadSession(sessionId, phoneNumber);
    if (!loadedSession) {
    res.set('Content-Type', 'text/plain');
    return res.send(end('Kikao hiki hakihusiani na nambari hii. Anzisha kikao kipya.'));
    }
    const session = loadedSession;
    const inputs = text ? String(text).split('*') : [];
    const lastInput = inputs[inputs.length - 1] || '';

    if (!session.userType && session.currentMenu === 'main') {
      const registered = await resolveRegisteredRole(phoneNumber);
      if (registered) {
        session.userType = registered.role;
        session.userData = { record: registered.record };
        session.currentMenu = registered.role === 'farmer' ? 'farmer_menu' : 'buyer_menu';
        session.history = [];
      }
    }

    let response;

    if (lastInput === '0' && session.currentMenu !== 'main' &&
        !session.currentMenu.startsWith('register_') &&
        session.currentMenu !== 'sell_price' &&
        session.currentMenu !== 'sell_quantity' &&
        session.currentMenu !== 'buyer_quantity') {
      goBack(session);
      response = con(
        session.userType === 'farmer' ? farmerMenu :
        session.userType === 'buyer' ? buyerMenu :
        welcomeMenu
      );
    } else if (session.currentMenu === 'main') {
      response = await handleMain(lastInput, session);
    } else if (session.currentMenu.startsWith('register_farmer')) {
      response = await handleFarmerRegistration(lastInput, session);
    } else if (session.currentMenu.startsWith('register_buyer')) {
      response = await handleBuyerRegistration(lastInput, session);
    } else if (session.currentMenu === 'farmer_menu') {
      response = await handleFarmerMenu(lastInput, session);
    } else if (session.currentMenu === 'buyer_menu') {
      response = await handleBuyerMenu(lastInput, session);
    } else if (session.currentMenu.startsWith('sell_')) {
      response = await handleSellProduce(lastInput, session);
    } else if (session.currentMenu.startsWith('buyer_')) {
      response = await handleBuyerSearch(lastInput, session);
    } else if (session.currentMenu === 'orders') {
      response = await handleOrders(lastInput, session);
    } else {
      response = await handleSimpleMenu(lastInput, session);
    }

    if (response?.startsWith('END')) {
      sessions.delete(sessionId);
      await ussdSessionsDB.delete(sessionId);
    } else {
      await persistSession(sessionId, session);
      if (response && !response.startsWith('CON') && !response.startsWith('END')) {
        response = con(response);
      }
    }

    res.set('Content-Type', 'text/plain');
    return res.send(response);
  } catch (error) {
    console.error('USSD Error:', error);
    res.set('Content-Type', 'text/plain');
    return res.send(end('Kuna hitilafu. Jaribu tena baadaye.'));
  }
};

export const getUSSDSessions = async (req, res) => {
  try {
    const stored = await ussdSessionsDB.getAll();
    if (stored.success) {
      const activeSessions = stored.data.filter(
        (item) => !isExpired(resolveSessionExpiresAt(item))
      );
      return res.json({
        success: true,
        sessionTimeoutMs: USSD_SESSION_TIMEOUT_MS,
        sessions: activeSessions,
        count: activeSessions.length
      });
    }
    const sessionData = [];
    for (const [id, data] of sessions.entries()) {
      if (isExpired(data.expiresAt)) {
        sessions.delete(id);
        continue;
      }
      sessionData.push({ sessionId: id, ...data });
    }
    return res.json({
      success: true,
      sessionTimeoutMs: USSD_SESSION_TIMEOUT_MS,
      sessions: sessionData,
      count: sessionData.length
    });
  } catch (error) {
    console.error('Error getting USSD sessions:', error);
    return res.status(500).json({
      success: false,
      message: 'Error retrieving USSD sessions'
    });
  }
};

export const clearUSSDSessions = async (req, res) => {
  try {
    sessions.clear();
    await ussdSessionsDB.clearAll();
    return res.json({
      success: true,
      message: 'All USSD sessions cleared'
    });
  } catch (error) {
    console.error('Error clearing USSD sessions:', error);
    return res.status(500).json({
      success: false,
      message: 'Error clearing USSD sessions'
    });
  }
};

export default {
  handleUSSD,
  getUSSDSessions,
  clearUSSDSessions
};
