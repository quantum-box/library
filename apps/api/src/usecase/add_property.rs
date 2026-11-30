use crate::usecase::{
    AddPropertyInputData, AddPropertyInputPort, AddPropertyType,
};
use database_manager::domain::{Property, PropertyType, TypeRelation};
use std::sync::Arc;
use tachyon_sdk::auth::{AuthApp, CheckPolicyInput};

#[derive(Debug, Clone)]
pub struct AddProperty {
    get_org_by_username:
        Arc<dyn crate::usecase::GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn crate::usecase::GetRepoByUsernameQuery>,
    auth: Arc<dyn AuthApp>,
    database: Arc<database_manager::App>,
}

impl AddProperty {
    pub fn new(
        get_org_by_username: Arc<
            dyn crate::usecase::GetOrganizationByUsernameQuery,
        >,
        get_repo_by_username: Arc<
            dyn crate::usecase::GetRepoByUsernameQuery,
        >,
        auth: Arc<dyn AuthApp>,
        database: Arc<database_manager::App>,
    ) -> Arc<Self> {
        Arc::new(Self {
            get_org_by_username,
            get_repo_by_username,
            auth,
            database,
        })
    }
}

#[async_trait::async_trait]
impl AddPropertyInputPort for AddProperty {
    #[tracing::instrument(name = "AddProperty::execute", skip(self))]
    async fn execute<'a>(
        &self,
        input: AddPropertyInputData<'a>,
    ) -> errors::Result<Property> {
        let org = self
            .get_org_by_username
            .execute(&input.org_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::Error::not_found("organization"))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &input.repo_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::Error::not_found("repo"))?;

        let scope = super::authorization_scope_for_org(
            input.multi_tenancy,
            repo.organization_id(),
        )?;
        self.auth
            .check_policy(&CheckPolicyInput {
                executor: input.executor,
                multi_tenancy: &scope,
                action: "library:DatabaseAddProperty",
            })
            .await?;

        // TODO: add English comment
        // let user = self
        //     .auth
        //     .authentication()
        //     .get_user(input.operator_id, &input.actor.get_id().parse()?)
        //     .await
        //     .map_err(|e| {
        //         errors::Error::application_logic_error(e.to_string())
        //     })?
        //     .ok_or(errors::Error::not_found("user"))?;
        // repo.can_write(user.id())?;

        let database_id = repo
            .databases()
            .first()
            .ok_or_else(|| errors::Error::not_found("database"))?;
        let property_type = match input.property_type {
            AddPropertyType::Defined(property_type) => property_type,
            AddPropertyType::Parent => PropertyType::Relation(
                TypeRelation::parent(database_id.clone()),
            ),
        };
        super::computed_properties::authorize_definition(
            &self.database,
            self.get_repo_by_username.as_ref(),
            self.auth.as_ref(),
            (input.executor, input.multi_tenancy),
            org.id(),
            database_id,
            &property_type,
        )
        .await?;
        let property = self
            .database
            .add_property()
            .execute(database_manager::usecase::AddPropertyInputData {
                executor: input.executor,
                multi_tenancy: input.multi_tenancy,
                tenant_id: org.id(),
                database_id,
                display_name: input.property_display_name.as_deref(),
                name: &input.property_name,
                property_type,
            })
            .await?;
        Ok(property)
    }
}
