-- Club fund rules: a text the admin writes (one rule per line) shown on the fund page.
-- Prefilled with the club's current rules.

alter table public.fund_settings
  add column rules text constraint fund_settings_rules_check check (char_length(rules) <= 10000);

grant select (rules) on public.fund_settings to authenticated;

create or replace function public.set_fund_rules(p_club_id uuid, p_rules text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rules text := nullif(btrim(coalesce(p_rules, '')), '');
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can change the fund settings' using errcode = '42501';
  end if;
  if char_length(v_rules) > 10000 then
    raise exception 'The rules are too long (up to 10,000 characters)' using errcode = 'P0001';
  end if;
  insert into public.fund_settings (club_id, rules)
  values (p_club_id, v_rules)
  on conflict (club_id) do update set rules = excluded.rules;
end;
$$;

insert into public.fund_settings (club_id, rules)
select c.id, $rules$
Fondo paskirtis ir sudėtis. Fondas skirtas bendrų grupės veiklų ir poreikių išlaidoms visiškai arba iš dalies padengti: kelionėms, renginiams, atributikai ir kitoms bendroms iniciatyvoms. Fondą sudaro sezono nario mokestis ir kiekvieno susitikimo (meet'o) metu renkami įnašai.
Fondo nuosavybė. Į fondą įnešti pinigai tampa bendra grupės nuosavybe ir nebepriklauso individualiam grupės nariui.
Įnašų grąžinimas. Narys neturi garantijos, kad iš fondo gaus tokią pačią sumą, kokią į jį įnešė.
Fondo lėšų paskirstymas. Naudojant didesnę fondo dalį kelionėms ar kitoms bendroms veikloms, kiekvienam nariui skiriama suma nustatoma atsižvelgiant į jo lankomumą ir įsitraukimą.
Bendras sprendimų priėmimas. Visi grupės nariai bendrai sprendžia, kam ir kokia fondo suma bus skiriama.
Minimalus įsitraukimas. Retai susitikimuose dalyvaujantiems nariams gali būti skiriama mažesnė fondo suma arba lėšos apskritai neskiriamos, priklausomai nuo bendro grupės sprendimo.
Atsakomybė už lankomumo apskaitą. Kiekvienas narys yra atsakingas už savo lankomumo stulpelyje pateiktų duomenų teisingumą.
Lankomumo klaidų taisymas. Pastebėjęs netikslumų savo lankomumo apskaitoje, narys privalo apie juos informuoti Paulių.
Kas yra organizavimo fail: žmogus prisiima organizuoti ir nepadaro. Eventas turi būti sutartas ir sukurtas ne vėliau nei 2 dienos prieš meet'ą (jei vėliau ir dėl to atkrenta žmonės - tai organizavimo fail). Neskaitoma tik dėl svarbios priežasties
Fondas leidžiamas dalykam kuriem pritaria daugiau nei 50% žmonių, bet kiekvienas eligible narys (su geru lankomumu ir sumokėjęs nario mokestį) turi veto teisę ir gali ją panaudoti jei turi gerus argumentus. Kuo veto teisę naudojančio žmogaus lankomumas ir organizuotų meet'ų kiekis didesnis lyginant su dauguma/vidurkiu tuo jo balsas svarbesnis. Mažas lankomumas/organizavimo skaičius bei organizavimo fail'ai mažina balsavimo svorį
$rules$
  from public.clubs c
on conflict (club_id) do update set rules = excluded.rules
 where public.fund_settings.rules is null;

-- Trim the blank lines the $rules$ quoting adds.
update public.fund_settings set rules = btrim(rules, E' \n') where rules is not null;

revoke all on function public.set_fund_rules(uuid, text) from public, anon;
grant execute on function public.set_fund_rules(uuid, text) to authenticated;
