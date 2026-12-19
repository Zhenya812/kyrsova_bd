import jwt from "jsonwebtoken";
import { authenticate, allowRoles } from "../../src/middleware/auth.js";
const secret="unit-test-secret-that-is-at-least-32-characters";
function response(){return {code:200,body:null,status(n){this.code=n;return this},json(b){this.body=b;return this}}}

describe("auth middleware",()=>{
 beforeEach(()=>{process.env.JWT_SECRET=secret;});
 test("requires bearer token",()=>{const res=response();authenticate({headers:{}},res,()=>{throw Error("unexpected next")});expect(res.code).toBe(401);});
 test("attaches decoded identity for a valid token",()=>{const req={headers:{authorization:`Bearer ${jwt.sign({sub:"12",role:"admin"},secret)}`}};let called=false;authenticate(req,response(),()=>{called=true});expect(called).toBe(true);expect(req.user.sub).toBe("12");});
 test("rejects invalid token",()=>{const res=response();authenticate({headers:{authorization:"Bearer invalid"}},res,()=>{throw Error("unexpected next")});expect(res.code).toBe(401);});
 test("checks allowed roles",()=>{let next=false;allowRoles("admin")({user:{role:"admin"}},{status(){throw Error("unexpected status")}},()=>next=true);expect(next).toBe(true);const res=response();allowRoles("admin")({user:{role:"sales_assistant"}},res,()=>{});expect(res.code).toBe(403);});
});
