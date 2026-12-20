/**
 * Generates src/data/medicines.json (300 common Indian medicines) from the compact table below.
 * Run: node scripts/build-seed.ts
 *
 * Row format: name | strength | form | composition | manufacturer | pack | category
 * pack codes:  T15x10 = tablets, strip of 15, box of 10 strips   C10x10 = capsules (same shape)
 *              T10    = tablets, strip of 10 (no box level)       TB100 = tablets in a bottle of 100
 *              B = bottle   U = tube   V = vial   A = ampoule   P = piece   K = pack
 *              S30 = sachets, box of 30    R20 = respules, box of 20
 * category → HSN (6-digit): pen 300410 · abx 300420 · ins 300431 · ster 300432 · horm 300439 ·
 *            vit 300450 · oth/ayur 300490 · diag 382200
 * GST: 5% for all (medicines moved from 12% to 5% on 22 Sep 2025). Pack sizes, manufacturers and
 * rates are indicative — shops should verify against their own stock.
 */
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const RAW = `
Dolo 650|650 mg|tablet|Paracetamol 650 mg|Micro Labs|T15x10|oth
Dolo 250 Suspension|250 mg/5 ml|suspension|Paracetamol 250 mg/5 ml|Micro Labs|B|oth
Calpol 500|500 mg|tablet|Paracetamol 500 mg|GSK|T15x10|oth
Calpol 650|650 mg|tablet|Paracetamol 650 mg|GSK|T15x10|oth
Calpol Syrup|120 mg/5 ml|syrup|Paracetamol 120 mg/5 ml|GSK|B|oth
Crocin Advance|500 mg|tablet|Paracetamol 500 mg|Haleon|T15x10|oth
Crocin 650|650 mg|tablet|Paracetamol 650 mg|Haleon|T15x10|oth
Crocin Pain Relief|650 mg + 50 mg|tablet|Paracetamol 650 mg + Caffeine 50 mg|Haleon|T15x10|oth
Pacimol 650|650 mg|tablet|Paracetamol 650 mg|Ipca|T15x10|oth
Combiflam|400 mg + 325 mg|tablet|Ibuprofen 400 mg + Paracetamol 325 mg|Sanofi|T20x10|oth
Brufen 400|400 mg|tablet|Ibuprofen 400 mg|Abbott|T15x10|oth
Zerodol SP|100 mg + 325 mg + 15 mg|tablet|Aceclofenac 100 mg + Paracetamol 325 mg + Serratiopeptidase 15 mg|Ipca|T10x10|oth
Zerodol P|100 mg + 325 mg|tablet|Aceclofenac 100 mg + Paracetamol 325 mg|Ipca|T10x10|oth
Hifenac P|100 mg + 325 mg|tablet|Aceclofenac 100 mg + Paracetamol 325 mg|Intas|T10x10|oth
Voveran SR 100|100 mg|tablet|Diclofenac Sodium 100 mg (SR)|Dr. Reddy's|T15x10|oth
Voveran 50|50 mg|tablet|Diclofenac Sodium 50 mg|Dr. Reddy's|T15x10|oth
Nise 100|100 mg|tablet|Nimesulide 100 mg|Dr. Reddy's|T15x10|oth
Nucoxia 90|90 mg|tablet|Etoricoxib 90 mg|Zydus|T10x10|oth
Meftal Spas|250 mg + 10 mg|tablet|Mefenamic Acid 250 mg + Dicyclomine 10 mg|Blue Cross|T10x10|oth
Saridon|250 mg + 150 mg + 50 mg|tablet|Paracetamol 250 mg + Propyphenazone 150 mg + Caffeine 50 mg|Bayer|T10x10|oth
Disprin|350 mg|tablet|Aspirin 350 mg|Reckitt|T10x10|oth
Myoril 4|4 mg|capsule|Thiocolchicoside 4 mg|Sanofi|C10x10|oth
Volini Gel|30 g|gel|Diclofenac Diethylamine 1.16% + Methyl Salicylate + Menthol + Linseed Oil|Sun Pharma|U|oth
Volini Spray|40 g|spray|Diclofenac Diethylamine + Methyl Salicylate + Menthol|Sun Pharma|P|oth
Moov Cream|50 g|cream|Wintergreen Oil + Menthol + Eucalyptus Oil + Turpentine Oil|Reckitt|U|ayur
Iodex Balm|40 g|balm|Methyl Salicylate + Eucalyptus Oil + Turpentine Oil|Haleon|P|ayur
Zandu Balm|8 ml|balm|Menthol + Wintergreen Oil + Camphor + Eucalyptus Oil|Emami|P|ayur
Vicks VapoRub|25 ml|balm|Menthol + Camphor + Eucalyptus Oil|P&G|P|ayur
Cetzine|10 mg|tablet|Cetirizine 10 mg|GSK|T10x10|oth
Okacet|10 mg|tablet|Cetirizine 10 mg|Cipla|T10x10|oth
Levocet|5 mg|tablet|Levocetirizine 5 mg|Hetero|T10x10|oth
Levocet M|5 mg + 10 mg|tablet|Levocetirizine 5 mg + Montelukast 10 mg|Hetero|T10x10|oth
Xyzal|5 mg|tablet|Levocetirizine 5 mg|Dr. Reddy's|T10x10|oth
Allegra 120|120 mg|tablet|Fexofenadine 120 mg|Sanofi|T10x10|oth
Allegra 180|180 mg|tablet|Fexofenadine 180 mg|Sanofi|T10x10|oth
Allegra M|120 mg + 10 mg|tablet|Fexofenadine 120 mg + Montelukast 10 mg|Sanofi|T10x10|oth
Montair LC|10 mg + 5 mg|tablet|Montelukast 10 mg + Levocetirizine 5 mg|Cipla|T15x10|oth
Montair 10|10 mg|tablet|Montelukast 10 mg|Cipla|T15x10|oth
Montek LC|10 mg + 5 mg|tablet|Montelukast 10 mg + Levocetirizine 5 mg|Sun Pharma|T10x10|oth
Telekast L|10 mg + 5 mg|tablet|Montelukast 10 mg + Levocetirizine 5 mg|Lupin|T10x10|oth
Avil 25|25 mg|tablet|Pheniramine Maleate 25 mg|Sanofi|T15x10|oth
Sinarest|500 mg + 10 mg + 2 mg + 30 mg|tablet|Paracetamol 500 mg + Phenylephrine 10 mg + Chlorpheniramine 2 mg + Caffeine 30 mg|Centaur|T10x10|oth
Cheston Cold|5 mg + 325 mg + 5 mg|tablet|Cetirizine 5 mg + Paracetamol 325 mg + Phenylephrine 5 mg|Cipla|T10x10|oth
Vicks Action 500 Advanced|500 mg + 10 mg + 30 mg|tablet|Paracetamol 500 mg + Phenylephrine 10 mg + Caffeine 30 mg|P&G|T10x10|oth
Crocin Cold and Flu Max|500 mg + 10 mg + 2 mg|tablet|Paracetamol 500 mg + Phenylephrine 10 mg + Chlorpheniramine 2 mg|Haleon|T10x10|oth
Benadryl Cough Formula|150 ml|syrup|Diphenhydramine 14.08 mg + Ammonium Chloride 138 mg + Sodium Citrate 57.03 mg + Menthol 1.14 mg per 5 ml|Kenvue|B|oth
Ascoril LS|100 ml|syrup|Ambroxol 30 mg + Levosalbutamol 1 mg + Guaifenesin 50 mg per 10 ml|Glenmark|B|oth
Ascoril D Plus|100 ml|syrup|Dextromethorphan + Phenylephrine + Chlorpheniramine|Glenmark|B|oth
Grilinctus|100 ml|syrup|Dextromethorphan + Chlorpheniramine + Guaifenesin + Ammonium Chloride|Franco-Indian|B|oth
Honitus Syrup|100 ml|syrup|Tulsi + Mulethi + Banafsha + Honey (Ayurvedic)|Dabur|B|ayur
Koflet Syrup|100 ml|syrup|Vasaka + Licorice + Honey (Ayurvedic)|Himalaya|B|ayur
Mucinac 600|600 mg|tablet|Acetylcysteine 600 mg|Cipla|T10x10|oth
Strepsils Orange|0.6 mg + 1.2 mg|lozenge|Amylmetacresol 0.6 mg + Dichlorobenzyl Alcohol 1.2 mg|Reckitt|T8x25|oth
Asthalin Inhaler|100 mcg|inhaler|Salbutamol 100 mcg per dose|Cipla|P|oth
Asthalin 4|4 mg|tablet|Salbutamol 4 mg|Cipla|T10x10|oth
Levolin Inhaler|50 mcg|inhaler|Levosalbutamol 50 mcg per dose|Cipla|P|oth
Budecort 200 Inhaler|200 mcg|inhaler|Budesonide 200 mcg per dose|Cipla|P|ster
Foracort 200 Inhaler|6 mcg + 200 mcg|inhaler|Formoterol 6 mcg + Budesonide 200 mcg per dose|Cipla|P|ster
Seroflo 250 Inhaler|25 mcg + 250 mcg|inhaler|Salmeterol 25 mcg + Fluticasone 250 mcg per dose|Cipla|P|ster
Duolin Respules|1.25 mg + 500 mcg|respules|Levosalbutamol 1.25 mg + Ipratropium 500 mcg per 2.5 ml|Cipla|R20|oth
Deriphyllin Retard 150|150 mg|tablet|Etofylline 115 mg + Theophylline 35 mg|Zydus|T10x10|oth
Otrivin Adult Nasal Spray|0.1%|nasal spray|Xylometazoline 0.1%|Haleon|B|oth
Otrivin Paediatric Nasal Drops|0.05%|nasal drops|Xylometazoline 0.05%|Haleon|B|oth
Nasivion Nasal Drops|0.05%|nasal drops|Oxymetazoline 0.05%|P&G|B|oth
Flomist Nasal Spray|50 mcg|nasal spray|Fluticasone Propionate 50 mcg per spray|Cipla|B|ster
Nasoclear Nasal Spray|0.65%|nasal spray|Sodium Chloride 0.65%|Cipla|B|oth
Augmentin 625 Duo|500 mg + 125 mg|tablet|Amoxicillin 500 mg + Clavulanic Acid 125 mg|GSK|T10x10|pen
Augmentin Duo Syrup|30 ml|suspension|Amoxicillin 200 mg + Clavulanic Acid 28.5 mg per 5 ml|GSK|B|pen
Clavam 625|500 mg + 125 mg|tablet|Amoxicillin 500 mg + Clavulanic Acid 125 mg|Alkem|T10x10|pen
Moxikind CV 625|500 mg + 125 mg|tablet|Amoxicillin 500 mg + Clavulanic Acid 125 mg|Mankind|T10x10|pen
Mox 500|500 mg|capsule|Amoxicillin 500 mg|Sun Pharma|C10x10|pen
Novamox 500|500 mg|capsule|Amoxicillin 500 mg|Cipla|C10x10|pen
Azithral 500|500 mg|tablet|Azithromycin 500 mg|Alembic|T3x10|abx
Azithral 250|250 mg|tablet|Azithromycin 250 mg|Alembic|T6x10|abx
Azithral Liquid|200 mg/5 ml|suspension|Azithromycin 200 mg/5 ml|Alembic|B|abx
Azee 500|500 mg|tablet|Azithromycin 500 mg|Cipla|T3x10|abx
Taxim-O 200|200 mg|tablet|Cefixime 200 mg|Alkem|T10x10|abx
Taxim 1 g Injection|1 g|injection|Cefotaxime 1 g|Alkem|V|abx
Zifi 200|200 mg|tablet|Cefixime 200 mg|FDC|T10x10|abx
Mahacef 200|200 mg|tablet|Cefixime 200 mg|Mankind|T10x10|abx
Cepodem 200|200 mg|tablet|Cefpodoxime 200 mg|Sun Pharma|T10x10|abx
Ceftum 500|500 mg|tablet|Cefuroxime Axetil 500 mg|GSK|T10x10|abx
Sporidex 500|500 mg|capsule|Cephalexin 500 mg|Sun Pharma|C10x10|abx
Monocef 1 g Injection|1 g|injection|Ceftriaxone 1 g|Aristo|V|abx
Ciplox 500|500 mg|tablet|Ciprofloxacin 500 mg|Cipla|T10x10|abx
Cifran 500|500 mg|tablet|Ciprofloxacin 500 mg|Sun Pharma|T10x10|abx
Norflox 400|400 mg|tablet|Norfloxacin 400 mg|Cipla|T10x10|abx
Norflox TZ|400 mg + 600 mg|tablet|Norfloxacin 400 mg + Tinidazole 600 mg|Cipla|T10x10|abx
Oflox 200|200 mg|tablet|Ofloxacin 200 mg|Cipla|T10x10|abx
O2 Tablet|200 mg + 500 mg|tablet|Ofloxacin 200 mg + Ornidazole 500 mg|Medley|T10x10|abx
Levoflox 500|500 mg|tablet|Levofloxacin 500 mg|Cipla|T10x10|abx
Doxy 1 L-DR Forte|100 mg|capsule|Doxycycline 100 mg + Lactic Acid Bacillus|USV|C10x10|abx
Metrogyl 400|400 mg|tablet|Metronidazole 400 mg|J B Chemicals|T15x10|oth
Flagyl 400|400 mg|tablet|Metronidazole 400 mg|Abbott|T15x10|oth
Niftran 100|100 mg|capsule|Nitrofurantoin 100 mg|Sun Pharma|C10x10|oth
Genticyn 80 Injection|80 mg/2 ml|injection|Gentamicin 80 mg/2 ml|Abbott|A|abx
Forcan 150|150 mg|tablet|Fluconazole 150 mg|Cipla|T1x10|oth
Zocon 150|150 mg|tablet|Fluconazole 150 mg|FDC|T1x10|oth
Itaspor 100|100 mg|capsule|Itraconazole 100 mg|Intas|C4x10|oth
Terbicip 250|250 mg|tablet|Terbinafine 250 mg|Cipla|T7x10|oth
Candid Cream|1%|cream|Clotrimazole 1%|Glenmark|U|oth
Candid B Cream|1% + 0.025%|cream|Clotrimazole 1% + Beclomethasone 0.025%|Glenmark|U|ster
Candid Dusting Powder|1%|powder|Clotrimazole 1%|Glenmark|P|oth
Candid V6|100 mg|vaginal tablet|Clotrimazole 100 mg|Glenmark|T6|oth
Lulifin Cream|1%|cream|Luliconazole 1%|Sun Pharma|U|oth
Zentel|400 mg|tablet|Albendazole 400 mg|GSK|T1x10|oth
Bandy Plus|400 mg + 6 mg|tablet|Albendazole 400 mg + Ivermectin 6 mg|Mankind|T1x10|oth
Ivermectol 12|12 mg|tablet|Ivermectin 12 mg|Sun Pharma|T1x10|oth
Acivir 400 DT|400 mg|tablet|Acyclovir 400 mg|Cipla|T5x10|oth
HCQS 200|200 mg|tablet|Hydroxychloroquine 200 mg|Ipca|T15x10|oth
Pan 40|40 mg|tablet|Pantoprazole 40 mg|Alkem|T15x10|oth
Pan 20|20 mg|tablet|Pantoprazole 20 mg|Alkem|T15x10|oth
Pan D|40 mg + 30 mg|capsule|Pantoprazole 40 mg + Domperidone 30 mg (SR)|Alkem|C15x10|oth
Pantocid 40|40 mg|tablet|Pantoprazole 40 mg|Sun Pharma|T15x10|oth
Pantocid DSR|40 mg + 30 mg|capsule|Pantoprazole 40 mg + Domperidone 30 mg (SR)|Sun Pharma|C15x10|oth
Pantop 40|40 mg|tablet|Pantoprazole 40 mg|Aristo|T15x10|oth
Razo 20|20 mg|tablet|Rabeprazole 20 mg|Dr. Reddy's|T15x10|oth
Razo D|20 mg + 30 mg|capsule|Rabeprazole 20 mg + Domperidone 30 mg (SR)|Dr. Reddy's|C15x10|oth
Rablet 20|20 mg|tablet|Rabeprazole 20 mg|Lupin|T15x10|oth
Omez 20|20 mg|capsule|Omeprazole 20 mg|Dr. Reddy's|C20x10|oth
Omez D|20 mg + 10 mg|capsule|Omeprazole 20 mg + Domperidone 10 mg|Dr. Reddy's|C15x10|oth
Nexpro 40|40 mg|tablet|Esomeprazole 40 mg|Torrent|T15x10|oth
Famocid 40|40 mg|tablet|Famotidine 40 mg|Sun Pharma|T14x10|oth
Digene Gel Mint|200 ml|suspension|Magnesium Hydroxide + Aluminium Hydroxide + Simethicone|Abbott|B|oth
Digene Tablet|chewable|tablet|Magnesium Aluminium Silicate + Magnesium Hydroxide + Aluminium Hydroxide + Simethicone|Abbott|T15x10|oth
Gelusil MPS|200 ml|suspension|Aluminium Hydroxide + Magnesium Hydroxide + Simethicone|Pfizer|B|oth
Mucaine Gel|200 ml|suspension|Aluminium Hydroxide + Magnesium Hydroxide + Oxetacaine|Pfizer|B|oth
Eno Fruit Salt|5 g|sachet|Sodium Bicarbonate + Citric Acid + Sodium Carbonate|Haleon|S30|oth
Emeset 4|4 mg|tablet|Ondansetron 4 mg|Cipla|T10x10|oth
Ondem 4|4 mg|tablet|Ondansetron 4 mg|Alkem|T10x10|oth
Vomikind 4|4 mg|tablet|Ondansetron 4 mg|Mankind|T10x10|oth
Domstal 10|10 mg|tablet|Domperidone 10 mg|Torrent|T10x10|oth
Perinorm|10 mg|tablet|Metoclopramide 10 mg|Ipca|T10x10|oth
Cyclopam|20 mg + 500 mg|tablet|Dicyclomine 20 mg + Paracetamol 500 mg|Indoco|T10x10|oth
Drotin 40|40 mg|tablet|Drotaverine 40 mg|Walter Bushnell|T10x10|oth
Drotin DS|80 mg|tablet|Drotaverine 80 mg|Walter Bushnell|T10x10|oth
Sporlac DS|120 million spores|tablet|Lactic Acid Bacillus 120 million spores|Sanzyme|T10x10|oth
Econorm Sachet|250 mg|sachet|Saccharomyces boulardii 250 mg|Dr. Reddy's|S10|oth
Enterogermina|2 billion spores/5 ml|suspension|Bacillus clausii 2 billion spores per 5 ml|Sanofi|B|oth
Vizylac|probiotic|capsule|Lactic Acid Bacillus|Unichem|C10x10|oth
Electral Powder|21.8 g|sachet|Oral Rehydration Salts (WHO formula)|FDC|S30|oth
Cremaffin Plus|225 ml|syrup|Liquid Paraffin + Milk of Magnesia + Sodium Picosulfate|Abbott|B|oth
Dulcolax 5|5 mg|tablet|Bisacodyl 5 mg|Sanofi|T10x10|oth
Duphalac|200 ml|syrup|Lactulose 10 g/15 ml|Abbott|B|oth
Eldoper|2 mg|capsule|Loperamide 2 mg|Micro Labs|C10x10|oth
Udiliv 300|300 mg|tablet|Ursodeoxycholic Acid 300 mg|Abbott|T15x10|oth
Pudin Hara Pearls|mint oil|capsule|Pudina Satva (Mint Oil) (Ayurvedic)|Dabur|C10x10|ayur
Liv 52|herbal|tablet|Himsra + Kasani + Mandur Bhasma (Ayurvedic)|Himalaya|TB100|ayur
Liv 52 Syrup|200 ml|syrup|Herbal liver tonic (Ayurvedic)|Himalaya|B|ayur
Aristozyme|200 ml|syrup|Fungal Diastase + Pepsin|Aristo|B|oth
Unienzyme|enzyme|tablet|Fungal Diastase + Papain + Activated Charcoal|Unichem|T15x10|oth
Glycomet 500|500 mg|tablet|Metformin 500 mg|USV|T20x10|oth
Glycomet 850|850 mg|tablet|Metformin 850 mg|USV|T20x10|oth
Glycomet GP 1|1 mg + 500 mg|tablet|Glimepiride 1 mg + Metformin 500 mg (SR)|USV|T15x10|oth
Glycomet GP 2|2 mg + 500 mg|tablet|Glimepiride 2 mg + Metformin 500 mg (SR)|USV|T15x10|oth
Glimisave M1|1 mg + 500 mg|tablet|Glimepiride 1 mg + Metformin 500 mg|Eris|T15x10|oth
Glimisave M2|2 mg + 500 mg|tablet|Glimepiride 2 mg + Metformin 500 mg|Eris|T15x10|oth
Amaryl 1|1 mg|tablet|Glimepiride 1 mg|Sanofi|T30x5|oth
Amaryl 2|2 mg|tablet|Glimepiride 2 mg|Sanofi|T30x5|oth
Amaryl M 1|1 mg + 500 mg|tablet|Glimepiride 1 mg + Metformin 500 mg (SR)|Sanofi|T15x10|oth
Janumet 50/500|50 mg + 500 mg|tablet|Sitagliptin 50 mg + Metformin 500 mg|MSD|T15x4|oth
Januvia 100|100 mg|tablet|Sitagliptin 100 mg|MSD|T7x4|oth
Galvus Met 50/500|50 mg + 500 mg|tablet|Vildagliptin 50 mg + Metformin 500 mg|Novartis|T15x4|oth
Trajenta 5|5 mg|tablet|Linagliptin 5 mg|Boehringer Ingelheim|T10x3|oth
Forxiga 10|10 mg|tablet|Dapagliflozin 10 mg|AstraZeneca|T14x2|oth
Jardiance 10|10 mg|tablet|Empagliflozin 10 mg|Boehringer Ingelheim|T10x3|oth
Jardiance 25|25 mg|tablet|Empagliflozin 25 mg|Boehringer Ingelheim|T10x3|oth
Diamicron XR 60|60 mg|tablet|Gliclazide 60 mg (MR)|Serdia|T10x10|oth
Volix 0.3|0.3 mg|tablet|Voglibose 0.3 mg|Sun Pharma|T10x10|oth
Huminsulin R 40 IU|40 IU/ml|injection|Human Insulin (Regular) 40 IU/ml, 10 ml|Eli Lilly|V|ins
Huminsulin 30/70 40 IU|40 IU/ml|injection|Human Insulin 30% Regular + 70% NPH 40 IU/ml, 10 ml|Eli Lilly|V|ins
Human Mixtard 30 40 IU|40 IU/ml|injection|Human Insulin 30% Soluble + 70% Isophane 40 IU/ml, 10 ml|Novo Nordisk|V|ins
Lantus Solostar|100 IU/ml|injection|Insulin Glargine 100 IU/ml, 3 ml pen|Sanofi|P|ins
Accu-Chek Active Strips|50 strips|test strips|Blood glucose test strips|Roche|K|diag
OneTouch Select Plus Strips|50 strips|test strips|Blood glucose test strips|LifeScan|K|diag
Telma 20|20 mg|tablet|Telmisartan 20 mg|Glenmark|T15x10|oth
Telma 40|40 mg|tablet|Telmisartan 40 mg|Glenmark|T15x10|oth
Telma 80|80 mg|tablet|Telmisartan 80 mg|Glenmark|T15x10|oth
Telma H|40 mg + 12.5 mg|tablet|Telmisartan 40 mg + Hydrochlorothiazide 12.5 mg|Glenmark|T15x10|oth
Telma AM|40 mg + 5 mg|tablet|Telmisartan 40 mg + Amlodipine 5 mg|Glenmark|T15x10|oth
Telmikind 40|40 mg|tablet|Telmisartan 40 mg|Mankind|T10x10|oth
Amlong 5|5 mg|tablet|Amlodipine 5 mg|Micro Labs|T15x10|oth
Amlong 2.5|2.5 mg|tablet|Amlodipine 2.5 mg|Micro Labs|T15x10|oth
Amlopres 5|5 mg|tablet|Amlodipine 5 mg|Cipla|T10x10|oth
Stamlo 5|5 mg|tablet|Amlodipine 5 mg|Dr. Reddy's|T15x10|oth
Losar 50|50 mg|tablet|Losartan 50 mg|Unichem|T15x10|oth
Losar H|50 mg + 12.5 mg|tablet|Losartan 50 mg + Hydrochlorothiazide 12.5 mg|Unichem|T15x10|oth
Olmezest 20|20 mg|tablet|Olmesartan 20 mg|Sun Pharma|T10x10|oth
Cilacar 10|10 mg|tablet|Cilnidipine 10 mg|J B Chemicals|T15x10|oth
Met XL 25|25 mg|tablet|Metoprolol Succinate 25 mg (ER)|Ajanta|T10x10|oth
Met XL 50|50 mg|tablet|Metoprolol Succinate 50 mg (ER)|Ajanta|T10x10|oth
Aten 50|50 mg|tablet|Atenolol 50 mg|Zydus|T14x10|oth
Concor 5|5 mg|tablet|Bisoprolol 5 mg|Merck|T10x10|oth
Nebicard 5|5 mg|tablet|Nebivolol 5 mg|Torrent|T10x10|oth
Atorva 10|10 mg|tablet|Atorvastatin 10 mg|Zydus|T15x10|oth
Atorva 20|20 mg|tablet|Atorvastatin 20 mg|Zydus|T15x10|oth
Atorva 40|40 mg|tablet|Atorvastatin 40 mg|Zydus|T15x10|oth
Storvas 10|10 mg|tablet|Atorvastatin 10 mg|Sun Pharma|T15x10|oth
Rosuvas 10|10 mg|tablet|Rosuvastatin 10 mg|Sun Pharma|T15x10|oth
Rosuvas 20|20 mg|tablet|Rosuvastatin 20 mg|Sun Pharma|T15x10|oth
Rozavel 10|10 mg|tablet|Rosuvastatin 10 mg|Sun Pharma|T15x10|oth
Ecosprin 75|75 mg|tablet|Aspirin 75 mg|USV|T14x10|oth
Ecosprin 150|150 mg|tablet|Aspirin 150 mg|USV|T14x10|oth
Ecosprin AV 75|75 mg + 10 mg|capsule|Aspirin 75 mg + Atorvastatin 10 mg|USV|C15x10|oth
Clopilet 75|75 mg|tablet|Clopidogrel 75 mg|Sun Pharma|T10x10|oth
Deplatt 75|75 mg|tablet|Clopidogrel 75 mg|Torrent|T15x10|oth
Clopitab 75|75 mg|tablet|Clopidogrel 75 mg|Lupin|T10x10|oth
Clopitab A 75|75 mg + 75 mg|capsule|Clopidogrel 75 mg + Aspirin 75 mg|Lupin|C10x10|oth
Sorbitrate 5|5 mg|tablet|Isosorbide Dinitrate 5 mg|Abbott|T50x4|oth
Lasix 40|40 mg|tablet|Furosemide 40 mg|Sanofi|T15x10|oth
Dytor 10|10 mg|tablet|Torsemide 10 mg|Cipla|T15x10|oth
Aldactone 25|25 mg|tablet|Spironolactone 25 mg|RPG Life Sciences|T15x10|oth
Warf 5|5 mg|tablet|Warfarin 5 mg|Cipla|T30x5|oth
Thyronorm 25 mcg|25 mcg|tablet|Thyroxine Sodium 25 mcg|Abbott|TB100|horm
Thyronorm 50 mcg|50 mcg|tablet|Thyroxine Sodium 50 mcg|Abbott|TB100|horm
Thyronorm 75 mcg|75 mcg|tablet|Thyroxine Sodium 75 mcg|Abbott|TB100|horm
Thyronorm 100 mcg|100 mcg|tablet|Thyroxine Sodium 100 mcg|Abbott|TB100|horm
Eltroxin 50 mcg|50 mcg|tablet|Thyroxine Sodium 50 mcg|GSK|TB100|horm
Neo-Mercazole 5|5 mg|tablet|Carbimazole 5 mg|Abbott|T100|horm
Becosules|B-complex + C|capsule|Vitamin B-complex + Vitamin C|Pfizer|C20x10|vit
Becosules Z|B-complex + C + Zinc|capsule|Vitamin B-complex + Vitamin C + Zinc|Pfizer|C20x10|vit
Neurobion Forte|B1 + B6 + B12|tablet|Vitamin B1 10 mg + B6 3 mg + B12 15 mcg + Niacinamide + Calcium Pantothenate|P&G Health|T30x5|vit
Shelcal 500|500 mg + 250 IU|tablet|Calcium Carbonate (eq. elemental Calcium 500 mg) + Vitamin D3 250 IU|Torrent|T15x10|vit
Shelcal HD|calcium + D3|tablet|Calcium + Vitamin D3 (high dose)|Torrent|T15x10|vit
Cipcal 500|500 mg + 250 IU|tablet|Calcium Carbonate + Vitamin D3|Cipla|T15x10|vit
Gemcal|0.25 mcg + 500 mg|capsule|Calcitriol 0.25 mcg + Calcium Carbonate 500 mg + Zinc 7.5 mg|Alkem|C10x10|vit
Calcirol Sachet|60000 IU|sachet|Cholecalciferol 60,000 IU|Zydus|S10|vit
Uprise D3 60K|60000 IU|capsule|Cholecalciferol 60,000 IU|Alkem|C4x10|vit
Supradyn|multivitamin|tablet|Multivitamin + Multimineral|Bayer|T15x10|vit
Zincovit|multivitamin + zinc|tablet|Multivitamin + Multimineral + Zinc|Apex Labs|T15x10|vit
Zincovit Syrup|200 ml|syrup|Multivitamin + Multimineral + Zinc|Apex Labs|B|vit
A to Z NS|multivitamin|tablet|Multivitamin + Multimineral|Alkem|T15x10|vit
Revital H|ginseng + multivitamin|capsule|Ginseng + Multivitamins + Minerals|Sun Pharma|C10x10|vit
Limcee 500|500 mg|tablet|Vitamin C 500 mg (chewable)|Abbott|T15x10|vit
Evion 400|400 mg|capsule|Vitamin E 400 mg|P&G Health|C10x10|vit
Folvite 5|5 mg|tablet|Folic Acid 5 mg|Pfizer|T30x10|vit
Autrin|iron + folic acid + B12|capsule|Ferrous Fumarate + Folic Acid + Vitamin B12|Pfizer|C30x5|vit
Livogen|152 mg + 1.5 mg|tablet|Ferrous Fumarate 152 mg + Folic Acid 1.5 mg|P&G Health|T15x10|vit
Orofer XT|100 mg + 1.5 mg|tablet|Ferrous Ascorbate 100 mg + Folic Acid 1.5 mg|Emcure|T10x10|vit
Dexorange|200 ml|syrup|Ferric Ammonium Citrate + Folic Acid + Vitamin B12|Franco-Indian|B|vit
Methycobal 500|500 mcg|tablet|Methylcobalamin 500 mcg|Eisai|T10x10|vit
Wysolone 5|5 mg|tablet|Prednisolone 5 mg|Pfizer|T15x10|ster
Wysolone 10|10 mg|tablet|Prednisolone 10 mg|Pfizer|T15x10|ster
Omnacortil 10|10 mg|tablet|Prednisolone 10 mg|Macleods|T10x10|ster
Omnacortil 20|20 mg|tablet|Prednisolone 20 mg|Macleods|T10x10|ster
Medrol 4|4 mg|tablet|Methylprednisolone 4 mg|Pfizer|T10x10|ster
Medrol 8|8 mg|tablet|Methylprednisolone 8 mg|Pfizer|T10x10|ster
Defcort 6|6 mg|tablet|Deflazacort 6 mg|Macleods|T10x10|ster
Dexona 0.5|0.5 mg|tablet|Dexamethasone 0.5 mg|Zydus|T20x10|ster
Betnovate C|0.1% + 3%|cream|Betamethasone Valerate 0.1% + Clioquinol 3%|GSK|U|ster
Betnovate N|0.1% + 0.5%|cream|Betamethasone Valerate 0.1% + Neomycin 0.5%|GSK|U|ster
Soframycin Skin Cream|1%|cream|Framycetin Sulphate 1%|Sanofi|U|abx
Neosporin Powder|antibiotic|powder|Neomycin + Polymyxin B + Bacitracin|GSK|P|abx
T-Bact Ointment|2%|ointment|Mupirocin 2%|GSK|U|abx
Fucidin Cream|2%|cream|Fusidic Acid 2%|Leo Pharma|U|abx
Tenovate Cream|0.05%|cream|Clobetasol Propionate 0.05%|GSK|U|ster
Momate Cream|0.1%|cream|Mometasone Furoate 0.1%|Glenmark|U|ster
Silverex Cream|1%|cream|Silver Sulphadiazine 1%|Sun Pharma|U|oth
Burnol Cream|antiseptic|cream|Aminacrine + Cetrimide|Dr. Morepen|U|oth
Boroline|20 g|cream|Boric Acid + Zinc Oxide|G D Pharma|U|oth
Benzac AC 2.5|2.5%|gel|Benzoyl Peroxide 2.5%|Galderma|U|oth
Adaferin Gel|0.1%|gel|Adapalene 0.1%|Galderma|U|oth
Clindac A Gel|1%|gel|Clindamycin 1%|Galderma|U|abx
Betadine Ointment|5%|ointment|Povidone Iodine 5%|Win-Medicare|U|oth
Betadine Solution|10%|solution|Povidone Iodine 10%|Win-Medicare|B|oth
Moxicip Eye Drops|0.5%|eye drops|Moxifloxacin 0.5%|Cipla|B|abx
Ciplox Eye Drops|0.3%|eye drops|Ciprofloxacin 0.3%|Cipla|B|abx
Tobrex Eye Drops|0.3%|eye drops|Tobramycin 0.3%|Novartis|B|abx
Refresh Tears|0.5%|eye drops|Carboxymethylcellulose 0.5%|AbbVie|B|oth
Candibiotic Ear Drops|ear drops|ear drops|Beclomethasone + Clotrimazole + Chloramphenicol + Lignocaine|Glenmark|B|abx
Pregaba 75|75 mg|capsule|Pregabalin 75 mg|Intas|C10x10|oth
Pregaba M 75|75 mg + 750 mcg|capsule|Pregabalin 75 mg + Methylcobalamin 750 mcg|Intas|C10x10|oth
Gabapin 300|300 mg|tablet|Gabapentin 300 mg|Intas|T10x10|oth
Gabapin NT|100 mg + 10 mg|tablet|Gabapentin 100 mg + Nortriptyline 10 mg|Intas|T10x10|oth
Nexito 10|10 mg|tablet|Escitalopram 10 mg|Sun Pharma|T10x10|oth
Tryptomer 10|10 mg|tablet|Amitriptyline 10 mg|Merind|T30x10|oth
Levipil 500|500 mg|tablet|Levetiracetam 500 mg|Sun Pharma|T10x10|oth
Valparin 200|200 mg|tablet|Sodium Valproate 200 mg|Sanofi|T10x10|oth
Eptoin 100|100 mg|tablet|Phenytoin 100 mg|Abbott|T15x10|oth
Tegretol 200|200 mg|tablet|Carbamazepine 200 mg|Novartis|T10x10|oth
Vertin 8|8 mg|tablet|Betahistine 8 mg|Abbott|T15x10|oth
Vertin 16|16 mg|tablet|Betahistine 16 mg|Abbott|T15x10|oth
Stugeron 25|25 mg|tablet|Cinnarizine 25 mg|Kenvue|T10x10|oth
Urimax 0.4|0.4 mg|capsule|Tamsulosin 0.4 mg|Cipla|C15x10|oth
Urimax D|0.4 mg + 0.5 mg|capsule|Tamsulosin 0.4 mg + Dutasteride 0.5 mg|Cipla|C15x10|oth
Cystone|herbal|tablet|Herbal (Ayurvedic) urinary formulation|Himalaya|TB60|ayur
Alkasol|100 ml|syrup|Disodium Hydrogen Citrate 1.37 g/5 ml|Stadmed|B|oth
Duphaston 10|10 mg|tablet|Dydrogesterone 10 mg|Abbott|T10x10|horm
Susten 200|200 mg|capsule|Progesterone 200 mg (natural micronised)|Sun Pharma|C10x10|horm
Primolut N|5 mg|tablet|Norethisterone 5 mg|Bayer|T10x10|horm
Unwanted 72|1.5 mg|tablet|Levonorgestrel 1.5 mg|Mankind|T1x10|horm
i-pill|1.5 mg|tablet|Levonorgestrel 1.5 mg|Piramal|T1x10|horm
Ovral L|0.15 mg + 0.03 mg|tablet|Levonorgestrel 0.15 mg + Ethinylestradiol 0.03 mg|Pfizer|T21x10|horm
Letroz 2.5|2.5 mg|tablet|Letrozole 2.5 mg|Sun Pharma|T5x10|oth
Trapic MF|500 mg + 250 mg|tablet|Tranexamic Acid 500 mg + Mefenamic Acid 250 mg|J B Chemicals|T10x10|oth
Pause 500|500 mg|tablet|Tranexamic Acid 500 mg|Torrent|T10x10|oth
Zyloric 100|100 mg|tablet|Allopurinol 100 mg|GSK|T10x10|oth
Febutaz 40|40 mg|tablet|Febuxostat 40 mg|Sun Pharma|T10x10|oth
Zycolchin 0.5|0.5 mg|tablet|Colchicine 0.5 mg|Zydus|T10x10|oth
Folitrax 7.5|7.5 mg|tablet|Methotrexate 7.5 mg|Ipca|T10x10|oth
`;

type Category = 'pen' | 'abx' | 'ins' | 'ster' | 'horm' | 'vit' | 'oth' | 'ayur' | 'diag';
const HSN: Record<Category, string> = {
  pen: '300410',
  abx: '300420',
  ins: '300431',
  ster: '300432',
  horm: '300439',
  vit: '300450',
  oth: '300490',
  ayur: '300490',
  diag: '382200',
};

function units(pack: string): { unit: string; factor: number }[] {
  let m = /^([TC])(\d+)x(\d+)$/.exec(pack);
  if (m) {
    const base = m[1] === 'T' ? 'tablet' : 'capsule';
    const strip = Number(m[2]);
    const box = strip * Number(m[3]);
    return strip === 1 ? [{ unit: base, factor: 1 }, { unit: 'box', factor: box }] : [{ unit: base, factor: 1 }, { unit: 'strip', factor: strip }, { unit: 'box', factor: box }];
  }
  m = /^([TC])(\d+)$/.exec(pack);
  if (m) return [{ unit: m[1] === 'T' ? 'tablet' : 'capsule', factor: 1 }, { unit: 'strip', factor: Number(m[2]) }];
  m = /^([TC])B(\d+)$/.exec(pack);
  if (m) return [{ unit: m[1] === 'T' ? 'tablet' : 'capsule', factor: 1 }, { unit: 'bottle', factor: Number(m[2]) }];
  m = /^S(\d+)$/.exec(pack);
  if (m) return [{ unit: 'sachet', factor: 1 }, { unit: 'box', factor: Number(m[1]) }];
  m = /^R(\d+)$/.exec(pack);
  if (m) return [{ unit: 'respule', factor: 1 }, { unit: 'box', factor: Number(m[1]) }];
  const single: Record<string, string> = { B: 'bottle', U: 'tube', V: 'vial', A: 'ampoule', P: 'piece', K: 'pack' };
  const u = single[pack];
  if (u) return [{ unit: u, factor: 1 }];
  throw new Error(`Unknown pack code ${pack}`);
}

const slug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');

const items = RAW.trim()
  .split('\n')
  .map((line, i) => {
    const parts = line.split('|').map((s) => s.trim());
    if (parts.length !== 7) throw new Error(`Line ${i + 1} has ${parts.length} fields: ${line}`);
    const [name, strength, form, composition, manufacturer, pack, cat] = parts as [string, string, string, string, string, string, Category];
    if (!HSN[cat]) throw new Error(`Unknown category ${cat} on line ${i + 1}`);
    const u = units(pack);
    const base = u[0]!;
    // Sensible default reorder level: two of the middle pack level (or 5 single items).
    const mid = u.find((x) => x.unit === 'strip') ?? u.find((x) => x.unit === 'bottle' && x.factor > 1);
    return {
      sku: slug(`${name}`),
      name,
      strength,
      form,
      composition,
      manufacturer,
      hsn: HSN[cat],
      gstRate: 5,
      units: u,
      reorderLevel: mid ? mid.factor * 2 : base.factor * 5,
    };
  });

const skus = new Set<string>();
for (const it of items) {
  if (skus.has(it.sku)) throw new Error(`Duplicate sku ${it.sku}`);
  skus.add(it.sku);
}
if (items.length !== 300) throw new Error(`Expected 300 medicines, got ${items.length}`);

const json = `${JSON.stringify({ version: 1, generated: 'scripts/build-seed.ts', count: items.length, items }, null, 1)}\n`;
writeFileSync(new URL('../src/data/medicines.json', import.meta.url), json);
console.log(`Wrote ${items.length} medicines, sha256 ${createHash('sha256').update(json).digest('hex').slice(0, 16)}…`);
