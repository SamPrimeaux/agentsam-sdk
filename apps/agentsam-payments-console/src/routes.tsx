import { createRoutes, route } from '@stripe/ui-extension-sdk/navigation';
import { getAgent } from './data/agent';
import { getSource } from './data/source';
import { DisputeDetail } from './pages/DisputeDetail';
import { CustomerDetail, PaymentDetail } from './pages/Details';
import { Home } from './pages/Home';

export const routes = createRoutes({
  home: route('/:tabId?', ({ tabId }, context) => <Home source={getSource(context)} agent={getAgent(context)} tabId={tabId} />),
  payment: route('/payments/:id', ({ id }, context) => <PaymentDetail key={id} source={getSource(context)} id={id} />),
  dispute: route('/disputes/:id', ({ id }, context) => <DisputeDetail key={id} source={getSource(context)} id={id} />),
  customer: route('/customers/:id', ({ id }, context) => <CustomerDetail key={id} source={getSource(context)} id={id} />),
});

declare module '@stripe/ui-extension-sdk/navigation' {
  interface RouteRegister {
    routes: typeof routes;
  }
}
