import { db, company } from '../supabase/tests/surface-fixture.mjs';
export async function installCollectionTransport(context) {
  await context.route(
    /\/src\/(connected-sources\.ts|custom-collections\.ts|pages\/Settings\.tsx)(\?.*)?$/,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        /^import .* from "\/src\/cloud.ts.*";$/m,
        `
        const hasPartialRecords = () => false;
        const signedInAccount = () => ({email:"owner@example.org"});
        const currentCompany = () => '${company}';
        const cloud = { rpc: async (name,args) => (await fetch('/sample/' + name, { method:'POST',body:JSON.stringify(args) })).json() };
        const useCloudStatus = () => ({status:'online'});
        cloud.auth = { getUser: async () => ({data:{}}) };
        const companyTeam = async () => [{role:'owner',email:'owner@example.org'}];
      `,
      );
      await route.fulfill({ response, body });
    },
  );
  await context.route('**/sample/**', async (route) => {
    const req = route.request();
    const name = req.url().split('/').pop();
    const args = JSON.parse(req.postData());
    const queries = {
      custom_collections: ['custom_collections($1)', [args.company]],
      create_collection: ['create_collection($1,$2,$3)', [args.company, args.name, args.fields]],
      define_collection: [
        'define_collection($1,$2,$3::jsonb,$4)',
        [args.company, args.name, JSON.stringify(args.definitions), args.collection],
      ],
      collection_rows: ['collection_rows($1,$2)', [args.company, args.collection]],
      write_collection_row: [
        'write_collection_row($1,$2,$3,$4,$5)',
        [args.company, args.collection, args.item, args.expected, args.values_list],
      ],
    };
    const [sql, params] = queries[name];
    try {
      const data = (await db.query('select public.' + sql + ' as value', params)).rows[0].value;
      await route.fulfill({ json: { data, error: null } });
    } catch (error) {
      console.error(error.message);
      await route.fulfill({ json: { error: { message: error.message } } });
    }
  });
}
