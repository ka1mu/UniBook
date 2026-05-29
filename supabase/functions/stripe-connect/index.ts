import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@12.0.0?target=deno&no-check";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") || "", {
  apiVersion: "2022-11-15",
  httpClient: Stripe.createFetchHttpClient(),
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  // OPTIONS プリフライトのハンドリング (CORS対応)
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const supabase = createClient(supabaseUrl, supabaseAnonKey);

    const url = new URL(req.url);
    const action = url.pathname.split("/").pop();

    // Webhookの場合は署名検証のために生のテキストボディが必要
    if (action === "webhook") {
      const signature = req.headers.get("stripe-signature");
      if (!signature) throw new Error("No signature");

      const rawBody = await req.text();
      const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
      if (!webhookSecret) throw new Error("No webhook secret configured");

      let event;
      try {
        event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
      } catch (err) {
        console.error(`Webhook Error: ${err.message}`);
        return new Response(`Webhook Error: ${err.message}`, { status: 400 });
      }

      if (event.type === 'payment_intent.succeeded') {
        const paymentIntent = event.data.object;
        const bookId = paymentIntent.metadata?.bookId;
        
        if (bookId) {
          // 本のステータスを確実に sold に変更
          await supabase
            .from('books')
            .update({ 
              status: 'sold', 
              stripe_payment_intent_id: paymentIntent.id 
            })
            .eq('id', bookId);
            
          console.log(`Successfully marked book ${bookId} as sold via webhook.`);
        }
      }

      return new Response(JSON.stringify({ received: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      });
    }

    // Webhook以外のルートはJSONとしてパース
    const body = await req.json().catch(() => ({}));

    // 1. Connectアカウント作成 ＆ オンボーディングリンク生成
    if (action === "create-connect-account") {
      const { userId, email, fullName } = body;
      if (!userId) throw new Error("userId is required");

      // 既存のConnectアカウントIDがあるかDBを確認
      const { data: profile } = await supabase
        .from("profiles")
        .select("stripe_connect_id")
        .eq("id", userId)
        .single();

      let stripeConnectId = profile?.stripe_connect_id;

      if (!stripeConnectId) {
        // ✅ Express アカウントの作成
        //    Standard より学生向けシンプルUI。KYCはStripeが実施（法的要件は同等）。
        const account = await stripe.accounts.create({
          type: "express",
          country: "JP",
          email: email || undefined,
          capabilities: {
            card_payments: { requested: true },
            transfers: { requested: true },
          },
          metadata: { userId },
        });
        stripeConnectId = account.id;

        // DBに Connect ID を保存
        const { error: dbErr } = await supabase
          .from("profiles")
          .update({ stripe_connect_id: stripeConnectId })
          .eq("id", userId);

        if (dbErr) throw dbErr;
      }

      // オンボーディングURL（登録手続き画面）の生成
      const accountLink = await stripe.accountLinks.create({
        account: stripeConnectId,
        refresh_url: `${req.headers.get("origin") || "http://localhost:5173"}/index.html`,
        return_url: `${req.headers.get("origin") || "http://localhost:5173"}/index.html`,
        type: "account_onboarding",
      });

      return new Response(JSON.stringify({ url: accountLink.url, stripeConnectId }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      });
    }

    // 2. 本人確認ステータスの同期
    if (action === "sync-connect-status") {
      const { userId, stripeConnectId } = body;
      if (!stripeConnectId || !userId) throw new Error("userId and stripeConnectId are required");

      const account = await stripe.accounts.retrieve(stripeConnectId);
      const chargesEnabled = account.charges_enabled;

      if (chargesEnabled) {
        const { error: dbErr } = await supabase
          .from("profiles")
          .update({ charges_enabled: true, is_kyc_verified: true })
          .eq("id", userId);
        if (dbErr) throw dbErr;
      }

      return new Response(JSON.stringify({ chargesEnabled }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      });
    }

    // 3. 決済生成（Destination Charge）
    //    Express では Destination Charge が推奨。
    //    プラットフォームが購入者からお金を受け取り、出品者へ自動転送する。
    if (action === "create-payment-intent") {
      const { bookId, sellerConnectId } = body;
      if (!bookId || !sellerConnectId) throw new Error("bookId and sellerConnectId are required");

      const { data: book } = await supabase
        .from("books")
        .select("price, title")
        .eq("id", bookId)
        .single();

      if (!book) throw new Error("Book not found");

      const price = book.price;
      const applicationFee = 500; // プラットフォーム手数料 (一律500円)
      const transferAmount = price - applicationFee;

      const paymentIntent = await stripe.paymentIntents.create({
        amount: price,
        currency: "jpy",
        payment_method_types: ["card"],
        transfer_data: {
          destination: sellerConnectId, // 出品者 Express アカウントへ送金
          amount: transferAmount,
        },
        metadata: {
          bookId,
          sellerConnectId,
          title: book.title,
        },
      });

      return new Response(
        JSON.stringify({
          clientSecret: paymentIntent.client_secret,
          paymentIntentId: paymentIntent.id,
          applicationFee,
          transferAmount,
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 200,
        }
      );
    }

    // 4. 緊急返金（Refund）
    //    Destination Charge の返金はプラットフォームのキーで直接実行。
    //    reverse_transfer: true で出品者への送金分も取り消す。
    if (action === "admin-refund") {
      const { paymentIntentId } = body;
      if (!paymentIntentId) throw new Error("paymentIntentId is required");

      const refund = await stripe.refunds.create({
        payment_intent: paymentIntentId,
        reverse_transfer: true,
      });

      return new Response(JSON.stringify({ refundId: refund.id }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      });
    }

    throw new Error("Invalid action");
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 400,
    });
  }
});
