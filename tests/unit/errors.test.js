import { AppError, errorHandler } from "../../src/utils/errors.js";
function response(sent=false){return {headersSent:sent,code:200,body:null,status(n){this.code=n;return this},json(b){this.body=b;return this}}}
describe("errorHandler",()=>{
 test("returns expected client error",()=>{const res=response();errorHandler(new AppError(422,"Помилка"),{},res,()=>{});expect(res.code).toBe(422);expect(res.body.error).toBe("Помилка");});
 test("maps database conflicts and validation errors",()=>{const duplicate=response();errorHandler({code:"P2002"},{},duplicate,()=>{});expect(duplicate.code).toBe(409);const invalid=response();errorHandler({name:"ZodError"},{},invalid,()=>{});expect(invalid.code).toBe(400);});
 test("hides unexpected internal details",()=>{const res=response();errorHandler(new Error("secret SQL"),{},res,()=>{});expect(res.code).toBe(500);expect(res.body.error).toBe("Внутрішня помилка сервера.");});
 test("delegates if response already started",()=>{const res=response(true);let delegated=false;errorHandler(new Error("x"),{},res,()=>delegated=true);expect(delegated).toBe(true);});
});
