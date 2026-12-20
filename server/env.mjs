import {createFeedSync} from './finance-feed-sync.mjs';
import {createDocuments,readR2Settings} from './document-services.mjs';
import {readWhatsAppConfig} from './whatsapp-config.mjs';
import {createBiteship} from './biteship.mjs';
import {createXendit} from './xendit.mjs';
import {readFileSync} from 'node:fs';
import {openDatabase,fileBucket} from './storage.mjs';
import {createCompanyAccount} from './create-account.mjs';
import {readExchangeRateKey} from './exchangerate-config.mjs';
import {readFeishuCredentials} from './feishu-config.mjs';
import {startFeishuSync} from '../lib/feishu-sync.mjs';
import {readEmployeeModelConfig} from './employee-model-config.mjs';
const key=Symbol.for('loongjump.node.storage');
export const env=globalThis[key]||(globalThis[key]={DB:openDatabase(),WHOLESALE_FILES:fileBucket()});
env.financeFeeds ||= createFeedSync(env.DB);
env.readExchangeRateKey=readExchangeRateKey;
env.readFeishuCredentials=readFeishuCredentials;
env.startFeishuSync=(actor,input)=>startFeishuSync(env.DB,readFeishuCredentials(),input,{trigger:'manual',actorId:actor.id});
// Provider-specific private credentials stay on the server.
env.readEmployeeAssistantConfig = () => readEmployeeModelConfig();

env.COMPANY_ACCOUNTS={create:(actor,input)=>createCompanyAccount(env.DB.sqlite,actor,input)};

const bestConfigFile = process.env.LOONGJUMP_BEST_CREDENTIALS_FILE;
const bestConfig = bestConfigFile ? JSON.parse(readFileSync(bestConfigFile,'utf8')) : {};
env.BEST_PARTNER_ID = bestConfigFile ? bestConfig.partnerId : process.env.BEST_PARTNER_ID;
env.BEST_API_SECRET = bestConfigFile ? bestConfig.secret : process.env.BEST_API_SECRET;

const storageSettings=readR2Settings(process.env.LOONGJUMP_R2_FILE)??process.env;
for(const key of ['MATERIALS_ENABLED','MATERIALS_S3_ENDPOINT','MATERIALS_S3_BUCKET','MATERIALS_S3_ACCESS_KEY','MATERIALS_S3_SECRET_KEY','MATERIALS_S3_REGION'])env[key]=storageSettings[key];
env.documents ||= createDocuments(env.DB,env);
env.readWhatsAppConfig = readWhatsAppConfig;
env.biteship ||= createBiteship(env.DB);
env.xendit ||= createXendit(env.DB);
