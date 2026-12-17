const assert = require('node:assert/strict');
const createLogin = require('../services/mobileCustomerLogin');

module.exports = async function testCustomerLogin() {
  let enabled = false, time = 0, code;
  const customer = {id:17,phone:'081234567890',genieacs_tag:'00259'};
  const login = createLogin({
    enabled:()=>enabled, customers:()=>[customer], now:()=>time,
    send:async (phone, value)=>{assert.equal(phone,'6281234567890'); code=value; return true;},
    issue:()=>({success:true})
  });
  const res = { status(){return this;}, json(value){return value;} };
  const submit = (loginId,challenge,otp)=>login({body:{loginId,challenge,otp}},res);
  for (const id of [customer.phone, '+6281234567890','00259','17']) assert((await submit(id)).success);
  assert(!(await submit('34567890')).success);
  enabled=true;
  assert(!(await submit('00259')).challenge);
  const first=await submit(customer.phone);
  assert(first.challenge && !first.success && !first.token);
  assert(!(await submit(customer.phone)).challenge);
  assert(!(await submit(customer.phone,first.challenge,'000000')).success);
  assert((await submit(customer.phone,first.challenge,code)).success);
  assert(!(await submit(customer.phone,first.challenge,code)).success);
  time+=61000;
  const second=await submit(customer.phone);
  time+=300001;
  assert(!(await submit(customer.phone,second.challenge,code)).success);
  console.log('PASS Android customer login, phone/tag/ID, OTP delivery, expiry and replay');
};
